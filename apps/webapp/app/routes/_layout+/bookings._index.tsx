import { useMemo } from "react";
import { TagUseFor } from "@prisma/client";
import type {
  MetaFunction,
  LoaderFunctionArgs,
  ShouldRevalidateFunction,
} from "react-router";
import {
  data,
  redirect,
  Link,
  Outlet,
  useLoaderData,
  useMatches,
} from "react-router";
import { Plus } from "lucide-react";
import {
  BOOKING_STATUS_LABELS,
  EmptyState,
  PageHeader,
  Pagination,
  SearchForm,
  StatusPill,
} from "~/components/pineapple/page-ui";
import { DateS } from "~/components/shared/date";
import { Button as PineappleButton } from "~/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { useSearchParams } from "~/hooks/search-params";
import { getBookingCustodianName } from "~/utils/bookings";
import BookingFilters from "~/components/booking/booking-filters";
import BulkActionsDropdown from "~/components/booking/bulk-actions-dropdown";
import CreateBookingDialog from "~/components/booking/create-booking-dialog";
import { ExportBookingsButton } from "~/components/booking/export-bookings-button";
import ListBookingsContent from "~/components/booking/list-bookings-content";
import { ErrorContent } from "~/components/errors";

import ContextualModal from "~/components/layout/contextual-modal";
import Header from "~/components/layout/header";
import type { HeaderData } from "~/components/layout/header/types";
import { List } from "~/components/list";
import { ListContentWrapper } from "~/components/list/content-wrapper";
import { Button } from "~/components/shared/button";
import { Th } from "~/components/table";
import { db } from "~/database/db.server";
import { useListContextLinkState } from "~/hooks/use-list-context";
import { hasGetAllValue } from "~/hooks/use-model-filters";
import { useRoleAccess } from "~/hooks/use-role-access";
import { decorateBookingsForList } from "~/modules/booking/list-flags.server";
import {
  getBookings,
  getBookingsFilterData,
  getBookingsListWhereParams,
} from "~/modules/booking/service.server";
import { redirectFromStalePendingApprovalFilter } from "~/modules/booking/stale-pending-filter.server";
import { setSelectedOrganizationIdCookie } from "~/modules/organization/context.server";
import { TAG_WITH_COLOR_SELECT } from "~/modules/tag/constants";
import {
  getTeamMemberForCustodianFilter,
  getTeamMemberForForm,
  getTeamMembersForNotify,
} from "~/modules/team-member/service.server";
import type { RouteHandleWithName } from "~/modules/types";
import { appendToMetaTitle } from "~/utils/append-to-meta-title";
import { bookingCustodianIsSelf } from "~/utils/bookings";
import { setCookie, userPrefs } from "~/utils/cookies.server";
import { makeShelfError, ShelfError } from "~/utils/error";
import { computeHasActiveFilters } from "~/utils/filter-params";
import { payload, error } from "~/utils/http.server";
import { parseMarkdownToReact } from "~/utils/md";
import { isPersonalOrg } from "~/utils/organization";
import {
  PermissionAction,
  PermissionEntity,
} from "~/utils/permissions/permission.data";
import { requirePermission } from "~/utils/roles.server";

export const bookingsSearchFieldTooltipText = `
可按不同字段搜索预约，多个关键词用逗号（,）分隔表示“或”关系。支持以下字段：
- 名称
- 描述
- 标签
- 保管人姓名（名或姓）
- 设备名称
- 设备条码或二维码
`;

export type BookingsIndexLoaderData = typeof loader;

export async function loader({ context, request }: LoaderFunctionArgs) {
  const authSession = context.getSession();
  const { userId } = authSession;

  try {
    const { organizationId, currentOrganization, access } =
      await requirePermission({
        userId,
        request,
        entity: PermissionEntity.booking,
        action: PermissionAction.read,
      });

    if (isPersonalOrg(currentOrganization)) {
      throw new ShelfError({
        cause: null,
        title: "Not allowed",
        message:
          "You cannot use bookings in a personal workspaces. Please create a Team workspace to create bookings.",
        label: "Booking",
        shouldBeCaptured: false,
      });
    }
    const {
      page,
      perPage,
      search,
      teamMemberIds,
      orderBy,
      orderDirection,
      selfServiceData,
      searchParams,
      cookie,
      filtersCookie,
      filters,
      redirectNeeded,
    } = await getBookingsFilterData({
      request,
      canSeeAllBookings: access.bookings.seeAll,
      organizationId,
      userId,
    });

    const hasActiveFilters = computeHasActiveFilters(searchParams);

    /** We only do that when we are on the index page */
    if (filters && redirectNeeded) {
      const cookieParams = new URLSearchParams(filters);
      return redirect(`/bookings?${cookieParams.toString()}`);
    }

    // A "Pending approval" filter left over from before approval was turned
    // off lands on the unfiltered list instead of an empty one.
    const stalePendingRedirect = await redirectFromStalePendingApprovalFilter({
      request,
      organizationId,
      searchParams,
      rewriteBookingsFilterCookie: true,
    });
    if (stalePendingRedirect) return stalePendingRedirect;

    const [
      { bookings, bookingCount },
      teamMembersData,
      teamMembersForFormData,
      tags,
      notifyData,
    ] = await Promise.all([
      getBookings({
        ...getBookingsListWhereParams({
          list: { kind: "index" },
          searchParams,
          organizationId,
          userId,
          custodianScope: selfServiceData?.custodianScope ?? null,
        }),
        canSeeAllDrafts: access.bookings.writeAll,
        page,
        perPage,
        orderBy,
        orderDirection,
        // PERF: the list renders booking-level fields plus an asset COUNT. The
        // per-booking `bookingAssets` payload existed only for the assets
        // drawer, which now fetches it from
        // `/api/bookings/:bookingId/assets-sidebar` when a row is expanded.
        includeAssets: false,
        extraInclude: {
          // Asset count for the row's drawer trigger, now that the pivot rows
          // themselves are no longer loaded.
          _count: { select: { bookingAssets: true } },
          tags: TAG_WITH_COLOR_SELECT,
          // Include outstanding model-level reservations so the
          // assets-sidebar drawer can render the "Unassigned model
          // reservations (N)" section — and so the drawer trigger opens
          // for pure book-by-model bookings (0 concrete assets, N
          // reserved models).
          modelRequests: {
            include: {
              assetModel: {
                select: { id: true, name: true },
              },
            },
          },
        },
      }),

      // team members for filter dropdown
      getTeamMemberForCustodianFilter({
        organizationId,
        selectedTeamMembers: teamMemberIds,
        getAll:
          searchParams.has("getAll") &&
          hasGetAllValue(searchParams, "teamMember"),
        filterByUserId: !access.custody.seeAll, // If they cant see custody, we dont render the filters anyways, however we still add this for performance reasons so we dont load all team members. This way we only load the current user's team member as that is the only one they can see
        userId,
      }),

      // Team members for the booking form: a member whose booking custodian is
      // fixed to themself needs their own team member guaranteed.
      bookingCustodianIsSelf(access)
        ? getTeamMemberForForm({
            organizationId,
            userId,
            access,
            getAll:
              searchParams.has("getAll") &&
              hasGetAllValue(searchParams, "teamMember"),
          })
        : Promise.resolve(null), // Everyone else reuses teamMembersData

      db.tag.findMany({
        where: {
          organizationId,
          OR: [
            { useFor: { isEmpty: true } },
            { useFor: { has: TagUseFor.BOOKING } },
          ],
        },
        orderBy: { name: "asc" },
      }),
      getTeamMembersForNotify({ organizationId }),
    ]);

    const totalPages = Math.ceil(bookingCount / perPage);

    /**
     * The two row pills — amber "Stock conflict" (≥1 over-committed
     * QUANTITY_TRACKED asset in this booking's window) and "Includes
     * unavailable assets" — both need a query the booking row cannot answer.
     * `decorateBookingsForList` runs them concurrently, bounded to the current
     * page's bookings. See `~/modules/booking/list-flags.server`.
     */
    const decoratedBookings = await decorateBookingsForList({
      bookings,
      organizationId,
    });

    const header: HeaderData = {
      title: "Bookings",
    };
    const modelName = {
      singular: "预约",
      plural: "预约",
    };

    return data(
      payload({
        header,
        currentOrganization,
        items: decoratedBookings,
        search,
        page,
        totalItems: bookingCount,
        totalPages,
        perPage,
        modelName,
        hasActiveFilters,
        ...teamMembersData,
        // Members fixed to themselves get dedicated form team members;
        // everyone else reuses the filter team members.
        teamMembersForForm:
          teamMembersForFormData?.teamMembers ?? teamMembersData.teamMembers,
        ...notifyData,
        tags,
        totalTags: tags.length,
        searchFieldTooltip: {
          title: "搜索预约",
          text: parseMarkdownToReact(bookingsSearchFieldTooltipText),
        },
      }),
      {
        headers: [
          setCookie(await userPrefs.serialize(cookie)),
          setCookie(await setSelectedOrganizationIdCookie(organizationId)),
          ...(filtersCookie ? [setCookie(filtersCookie)] : []),
        ],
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

export const handle = {
  name: "bookings.index",
  breadcrumb: () => <Link to="/bookings">Bookings</Link>,
};

export const shouldRevalidate: ShouldRevalidateFunction = ({
  actionResult,
  nextUrl,
  defaultShouldRevalidate,
}) => {
  /** Don't revalidate on manage-assets route */
  const isManageAssetsRoute = nextUrl.pathname.includes("manage-assets");

  if (isManageAssetsRoute || actionResult?.isTogglingSidebar) {
    return false;
  }
  return defaultShouldRevalidate;
};

export default function BookingsIndexPage({
  className,
}: {
  className?: string;
  disableBulkActions?: boolean;
} = {}) {
  const data = useLoaderData<BookingsIndexLoaderData>() as unknown as {
    items: Array<{
      id: string;
      name: string;
      status: string;
      description?: string | null;
      from: string | Date;
      to: string | Date;
      tags?: Array<{ id: string; name: string }>;
      _count?: { bookingAssets?: number };
      custodianTeamMember?: unknown;
      custodianUser?: unknown;
    }>;
    page: number;
    totalPages: number;
    totalItems: number;
    search: string;
    hasActiveFilters: boolean;
  };
  const [params, setParams] = useSearchParams();
  const status = params.get("status") ?? "";
  const searchTerm = data.search?.trim() ?? "";
  const hasSearch = searchTerm.length > 0;
  const hasActiveFilters = Boolean(data.hasActiveFilters);
  const clearSearchParams = new URLSearchParams(params);
  clearSearchParams.delete("s");
  clearSearchParams.delete("page");
  const clearSearchQuery = clearSearchParams.toString();
  const clearSearchHref = clearSearchQuery
    ? `/bookings?${clearSearchQuery}`
    : "/bookings";
  const tabs = [
    { label: "全部预约", value: "" },
    { label: "草稿", value: "DRAFT" },
    { label: "已预约", value: "RESERVED" },
    { label: "借用中", value: "ONGOING" },
    { label: "已超期", value: "OVERDUE" },
    { label: "已完成", value: "COMPLETE" },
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
    <div className={className}>
      <PageHeader
        title="预约管理"
        description="创建、审核与跟踪设备预约，冲突校验由原服务端逻辑负责。"
        actions={
          <PineappleButton asChild>
            <Link to="/bookings/new">
              <Plus className="mr-1.5 size-4" />
              新建预约
            </Link>
          </PineappleButton>
        }
      />

      <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <SearchForm placeholder="搜索预约名称…" defaultValue={data.search ?? ""} />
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
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>预约名称</TableHead>
                <TableHead>设备数</TableHead>
                <TableHead>保管人</TableHead>
                <TableHead>开始</TableHead>
                <TableHead>结束</TableHead>
                <TableHead>状态</TableHead>
                <TableHead className="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.items.map((booking) => {
                const st = BOOKING_STATUS_LABELS[booking.status] ?? {
                  label: booking.status,
                  tone: "neutral" as const,
                };
                return (
                  <TableRow key={booking.id}>
                    <TableCell>
                      <Link
                        to={`/bookings/${booking.id}/overview`}
                        className="font-medium text-gray-900 hover:text-primary"
                      >
                        {booking.name}
                      </Link>
                      <p className="max-w-xs truncate text-xs text-muted-foreground">
                        {booking.description || "无备注"}
                      </p>
                    </TableCell>
                    <TableCell>{booking._count?.bookingAssets ?? 0}</TableCell>
                    <TableCell className="text-muted-foreground">
                      {getBookingCustodianName(booking as any)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-muted-foreground">
                      <DateS date={booking.from} includeTime />
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-muted-foreground">
                      <DateS date={booking.to} includeTime />
                    </TableCell>
                    <TableCell>
                      <StatusPill tone={st.tone}>{st.label}</StatusPill>
                    </TableCell>
                    <TableCell className="text-right">
                      <PineappleButton asChild variant="ghost" size="sm">
                        <Link to={`/bookings/${booking.id}/overview`}>详情</Link>
                      </PineappleButton>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        ) : (
          (hasSearch ? (
            <EmptyState
              title="没有找到匹配的预约"
              description={`没有找到与“${searchTerm}”匹配的预约，请检查关键词或调整筛选条件后重试。`}
              actionHref={clearSearchHref}
              actionLabel="清除搜索"
            />
          ) : hasActiveFilters ? (
            <EmptyState
              title="当前筛选条件下没有预约"
              description="请调整筛选条件后再试。"
            />
          ) : (
            <EmptyState
              title="还没有预约记录"
              description="预约可以让团队提前锁定设备。创建第一条预约后，审核与借出流程即可开始。"
              actionHref="/bookings/new"
              actionLabel="创建第一条预约"
            />
          ))
        )}
        <Pagination
          page={data.page}
          totalPages={data.totalPages}
          totalItems={data.totalItems}
          basePath="/bookings"
        />
      </div>
      <Outlet />
    </div>
  );
}
