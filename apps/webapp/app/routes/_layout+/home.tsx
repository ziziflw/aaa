/**
 * Dashboard (`/` after auth).
 *
 * Server-side aggregates the workspace KPIs surfaced on the landing tile
 * grid: asset count, total inventory value (QT-aware: `value × quantity`
 * via raw SQL since Prisma's `aggregate({_sum})` can't multiply), assets
 * by category / status, locations, team members, recent activity, and
 * onboarding state. Renders the dashboard hero, KPI tiles, the asset-
 * by-status donut, and the onboarding checklist; tile clicks navigate
 * into the corresponding index page or report.
 */
import { Prisma } from "@prisma/client";
import type {
  MetaFunction,
  LoaderFunctionArgs,
  LinksFunction,
} from "react-router";
import {
  data,
  Link,
  useLoaderData,
  useRouteLoaderData,
} from "react-router";
import {
  ArrowRight,
  CalendarDays,
  CircleAlert,
  Package,
  Plus,
  ScanLine,
  Users,
  Warehouse,
} from "lucide-react";
import { ErrorContent } from "~/components/errors";
import type { HeaderData } from "~/components/layout/header/types";
import {
  ROLE_LABELS,
  getPineappleRole,
  isAdminLike,
  isManagerLike,
} from "~/components/pineapple/role";
import { DateS } from "~/components/shared/date";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "~/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { db } from "~/database/db.server";
import { ASSET_MODEL_IMAGE_SELECT } from "~/modules/asset/image-select";
import { getUpcomingRemindersForHomePage } from "~/modules/asset-reminder/service.server";
import { getBookings } from "~/modules/booking/service.server";

import styles from "~/styles/layout/skeleton-loading.css?url";
import { appendToMetaTitle } from "~/utils/append-to-meta-title";
import { getBookingCustodianName } from "~/utils/bookings";
import { getLocale } from "~/utils/client-hints";
import { userPrefs } from "~/utils/cookies.server";
import {
  buildAssetsByStatusChart,
  buildMonthlyGrowthData,
  checklistOptions,
  getCustodiansOrderedByTotalCustodies,
  resolveOnboardingChecklist,
} from "~/utils/dashboard.server";
import { ShelfError, makeShelfError } from "~/utils/error";
import { payload, error } from "~/utils/http.server";
import { parseMarkdownToReact } from "~/utils/md";
import {
  PermissionAction,
  PermissionEntity,
} from "~/utils/permissions/permission.data";
import { requirePermission } from "~/utils/roles.server";

export async function loader({ context, request }: LoaderFunctionArgs) {
  const authSession = context.getSession();
  const { userId } = authSession;

  try {
    const { organizationId, currentOrganization, organizations, role } =
      await requirePermission({
        userId,
        request,
        entity: PermissionEntity.dashboard,
        action: PermissionAction.read,
      });

    const twelveMonthsAgo = new Date();
    twelveMonthsAgo.setMonth(twelveMonthsAgo.getMonth() - 11);
    twelveMonthsAgo.setDate(1);
    twelveMonthsAgo.setHours(0, 0, 0, 0);

    // Fetch all data in parallel — targeted queries instead of loading all assets
    const [
      // 1a. Aggregated asset stats
      assetAggregation,
      valueKnownAssets,
      // 1b. Assets by status
      statusGroups,
      // 1c. Monthly growth data
      monthlyRows,
      baselineCount,
      // 1d. Top custodians (direct custody)
      directCustodians,
      // 1d. Bookings for custodian merge (ongoing + overdue)
      { bookings: ongoingAndOverdueBookings },
      // Upcoming bookings
      { bookings: upcomingBookings },
      // Overdue bookings
      { bookings: overdueBookings },
      // Active/ongoing bookings
      { bookings: activeBookings },
      // 1e. Newest 5 assets
      newAssets,
      // Upcoming reminders
      upcomingReminders,
      // Announcement
      announcement,
      // KPI counts
      teamMembersCount,
      locationDistribution,
      locationsCount,
      categoriesCount,
      // Onboarding checklist booleans
      checklistData,
      // Cookie
      cookieResult,
    ] = await Promise.all([
      // 1a. Asset count + total valuation
      // QT-aware: multiplies valuation × quantity so qty-tracked assets are not silently underreported.
      // `aggregate({_sum: { valuation }})` would only sum the per-unit price; QT assets with
      // quantity > 1 would silently underreport. `$queryRaw` lets us express the multiplication.
      // Archived assets are excluded from both halves (issue #382) — the dashboard
      // reflects active inventory, mirroring the default-hide on the asset index.
      Promise.all([
        db.asset
          .aggregate({
            where: { organizationId, archivedAt: null },
            _count: { _all: true },
          })
          .catch((cause) => {
            throw new ShelfError({
              cause,
              message: "Failed to load asset aggregation",
              additionalData: { userId, organizationId },
              label: "Dashboard",
            });
          }),
        db
          // `Asset.valuation` is mapped to the DB column `value` (@map),
          // so raw SQL must reference `value`. `COALESCE(quantity, 1)`
          // mirrors `getAssetTotalValue` (which treats nullable quantity
          // as 1, matching the INDIVIDUAL default). No `::bigint` cast —
          // it truncated fractional Float valuations. SUM on a Float ×
          // Int returns `double precision`, which arrives as a JS number.
          .$queryRaw<{ total: number | null }[]>(
            Prisma.sql`
            SELECT COALESCE(SUM(COALESCE(value, 0) * COALESCE(quantity, 1)), 0) AS total
            FROM "Asset"
            WHERE "organizationId" = ${organizationId}
              AND "archivedAt" IS NULL
          `
          )
          .catch((cause) => {
            throw new ShelfError({
              cause,
              message: "Failed to load asset total valuation",
              additionalData: { userId, organizationId },
              label: "Dashboard",
            });
          }),
      ]).then(([countResult, valuationRows]) => ({
        _count: countResult._count,
        totalValuation: Number(valuationRows[0]?.total ?? 0),
      })),

      // 1a. Count of assets with known valuation
      db.asset.count({
        where: { organizationId, valuation: { not: null }, archivedAt: null },
      }),

      // 1b. Assets grouped by status
      db.asset.groupBy({
        by: ["status"],
        where: { organizationId, archivedAt: null },
        _count: { _all: true },
      }),

      // 1c. Monthly asset creation counts (last 12 months)
      // Archived assets count here (issue #382): the chart says when assets
      // were added, so archiving one must not rewrite a past month. Its last
      // point can sit above the active-assets KPI beside it, by design.
      db.$queryRaw<{ month_start: Date; assets_created: number }[]>`
        SELECT date_trunc('month', "createdAt") AS month_start,
               COUNT(*)::int AS assets_created
        FROM "Asset"
        WHERE "organizationId" = ${organizationId}
          AND "createdAt" >= ${twelveMonthsAgo}
        GROUP BY 1
        ORDER BY 1`,

      // 1c. Baseline count (assets before the 12-month window)
      db.asset.count({
        // eslint-disable-next-line local-rules/require-archived-at-check-on-asset-queries -- why: growth history counts every asset ever added, archived included, so past months stay fixed
        where: {
          organizationId,
          createdAt: { lt: twelveMonthsAgo },
        },
      }),

      // 1d. Team members with direct custody counts
      db.teamMember.findMany({
        where: { organizationId, custodies: { some: {} } },
        include: {
          user: {
            select: {
              firstName: true,
              lastName: true,
              displayName: true,
              profilePicture: true,
              email: true,
            },
          },
          _count: { select: { custodies: true } },
        },
        orderBy: { custodies: { _count: "desc" } },
        take: 20,
      }),

      // 1d. Ongoing + overdue bookings for custodian merge
      // The four booking calls below render booking scalars, the custodian and
      // `_count.bookingAssets` — never an asset row — so they all skip the
      // per-booking asset payload.
      getBookings({
        organizationId,
        userId,
        page: 1,
        // `perPage` is clamped to 20 for anything over 100, so the previous
        // `perPage: 1000` merged custodians from the first 20 active bookings
        // only. `takeCap` is the bounded escape hatch that sees them all.
        takeCap: 1000,
        statuses: ["ONGOING", "OVERDUE"],
        includeAssets: false,
        extraInclude: {
          custodianTeamMember: true,
          custodianUser: true,
          _count: { select: { bookingAssets: true } },
        },
      }),

      // Upcoming bookings (RESERVED, starting from now)
      // Both bookingFrom and bookingTo are required for date filtering
      getBookings({
        organizationId,
        userId,
        page: 1,
        perPage: 5,
        statuses: ["RESERVED"],
        bookingFrom: new Date(),
        bookingTo: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
        includeAssets: false,
        extraInclude: {
          custodianTeamMember: true,
          custodianUser: true,
          _count: { select: { bookingAssets: true } },
        },
      }),

      // Overdue bookings
      getBookings({
        organizationId,
        userId,
        page: 1,
        perPage: 5,
        statuses: ["OVERDUE"],
        includeAssets: false,
        extraInclude: {
          custodianTeamMember: true,
          custodianUser: true,
          _count: { select: { bookingAssets: true } },
        },
      }),

      // Active/ongoing bookings
      getBookings({
        organizationId,
        userId,
        page: 1,
        perPage: 5,
        statuses: ["ONGOING"],
        includeAssets: false,
        extraInclude: {
          custodianTeamMember: true,
          custodianUser: true,
          _count: { select: { bookingAssets: true } },
        },
      }),

      // 1e. Newest 5 assets (exclude archived — issue #382)
      db.asset
        .findMany({
          where: { organizationId, archivedAt: null },
          orderBy: { createdAt: "desc" },
          take: 5,
          include: {
            category: true,
            custody: { select: { quantity: true } },
            // Model cover image — `<AssetImage>` renders it for assets with
            // no image of their own.
            ...ASSET_MODEL_IMAGE_SELECT,
          },
        })
        .catch((cause) => {
          throw new ShelfError({
            cause,
            message: "Failed to load newest assets",
            additionalData: { userId, organizationId },
            label: "Dashboard",
          });
        }),

      // Upcoming reminders
      getUpcomingRemindersForHomePage({ organizationId }),

      // Announcement
      db.announcement
        .findFirst({
          where: { published: true },
          orderBy: { createdAt: "desc" },
        })
        .catch((cause) => {
          throw new ShelfError({
            cause,
            message: "Failed to load announcement",
            additionalData: { userId, organizationId },
            label: "Dashboard",
          });
        }),

      // KPI: team members
      db.teamMember.count({
        where: { organizationId, deletedAt: null },
      }),

      // Location distribution (top 5)
      //
      // Raw SQL because neither Prisma shape can express what this widget
      // needs. `location._count.assetLocations` cannot exclude archived assets
      // (issue #382) and Prisma cannot order by a FILTERED relation count; a
      // groupBy on the pivot fixes both but counts ROWS, and the pivot is not
      // one row per (asset, location) — its partial uniques allow one manual
      // placement (assetKitId IS NULL) alongside kit-driven rows at the same
      // location, so an asset in a kit could be counted twice. COUNT(DISTINCT)
      // is the only form that gets the number and the ranking right together.
      db
        .$queryRaw<
          { locationId: string; locationName: string; assetCount: number }[]
        >(
          Prisma.sql`
            SELECT al."locationId"                     AS "locationId",
                   l.name                              AS "locationName",
                   COUNT(DISTINCT al."assetId")::int   AS "assetCount"
            FROM "AssetLocation" al
            JOIN "Location" l ON l.id = al."locationId"
            JOIN "Asset" a ON a.id = al."assetId"
            WHERE al."organizationId" = ${organizationId}
              AND a."archivedAt" IS NULL
            GROUP BY al."locationId", l.name
            HAVING COUNT(DISTINCT al."assetId") > 0
            ORDER BY COUNT(DISTINCT al."assetId") DESC
            LIMIT 5
          `
        )
        .catch((cause) => {
          throw new ShelfError({
            cause,
            message: "Failed to load location distribution",
            additionalData: { userId, organizationId },
            label: "Dashboard",
          });
        }),

      // KPI: total locations
      db.location.count({
        where: { organizationId },
      }),

      // KPI: total categories
      db.category.count({
        where: { organizationId },
      }),

      // Onboarding checklist counts
      // Joins this `Promise.all` rather than being awaited after it: nothing
      // above feeds it, so serialising it just added a round trip to the
      // loader's critical path.
      checklistOptions({ organizationId }),

      // Cookie
      userPrefs.parse(request.headers.get("Cookie")).then((c: any) => c || {}),
    ]);

    const totalAssets = assetAggregation._count._all;
    const totalValuation = assetAggregation.totalValuation;

    const onboardingChecklist = {
      hasAssets: totalAssets > 0,
      // `directCustodians` is already the "team members holding custody"
      // query, with the same where clause a custody count would use, and
      // `take: 20` cannot change a `> 0` test.
      hasCustodies: directCustodians.length > 0,
      ...checklistData,
    };
    const { showsChecklist, canImportAssets } =
      await resolveOnboardingChecklist({
        checklistOptions: onboardingChecklist,
        skipOnboardingChecklist: Boolean(cookieResult.skipOnboardingChecklist),
        importEligibility: { organizationId, organizations, userId, role },
      });

    const header: HeaderData = {
      title: "Home",
    };

    return payload({
      header,
      // KPI data
      totalAssets,
      teamMembersCount,
      locationsCount,
      categoriesCount,
      // Widget data
      upcomingBookings,
      overdueBookings,
      activeBookings,
      upcomingReminders,
      locationDistribution,
      // Existing dashboard data
      locale: getLocale(request),
      currency: currentOrganization?.currency,
      totalValuation,
      valueKnownAssets,
      newAssets,
      showsChecklist,
      canImportAssets,
      custodiansData: getCustodiansOrderedByTotalCustodies({
        directCustodians,
        bookings: ongoingAndOverdueBookings as any,
      }),
      assetsByStatus: buildAssetsByStatusChart(statusGroups),
      assetGrowthData: buildMonthlyGrowthData(monthlyRows, baselineCount),
      announcement: announcement
        ? {
            ...announcement,
            content: parseMarkdownToReact(announcement.content),
          }
        : null,
      checklistOptions: onboardingChecklist,
    });
  } catch (cause) {
    const reason = makeShelfError(cause);
    throw data(error(reason), { status: reason.status });
  }
}

export const meta: MetaFunction<typeof loader> = () => [
  { title: appendToMetaTitle("总览") },
];

export const links: LinksFunction = () => [{ rel: "stylesheet", href: styles }];

export const handle = {
  breadcrumb: () => <Link to="/home">Home</Link>,
};

export default function HomePage() {
  const {
    totalAssets,
    teamMembersCount,
    locationsCount,
    categoriesCount,
    totalValuation,
    currency,
    upcomingBookings,
    overdueBookings,
    activeBookings,
    assetsByStatus,
    newAssets,
    showsChecklist,
    checklistOptions,
  } = useLoaderData<typeof loader>();

  const layoutData = useRouteLoaderData("routes/_layout+/_layout") as
    | { currentOrganizationUserRoles?: string[]; currentOrganization?: { name: string } }
    | undefined;
  const roles = layoutData?.currentOrganizationUserRoles ?? [];
  const role = getPineappleRole(roles);
  const isAdmin = isAdminLike(role);
  const isManager = isManagerLike(role);

  const statusData = assetsByStatus?.chartData ?? [];
  const statusTotal = statusData.reduce((sum, item) => sum + item.assets, 0);
  const recentBookings = [...activeBookings, ...upcomingBookings].slice(0, 6);

  const money = new Intl.NumberFormat("zh-CN", {
    style: "currency",
    currency: currency || "CNY",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(totalValuation ?? 0);

  return (
    <div className="space-y-6">
      <section className="flex flex-col gap-4 rounded-2xl bg-white p-5 shadow-sm ring-1 ring-gray-100 md:flex-row md:items-center md:justify-between md:p-6">
        <div>
          <p className="text-xs font-medium text-primary">菠萝 · 工作台</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-gray-900">
            共享设备预约与借还总览
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {layoutData?.currentOrganization?.name ?? "当前工作空间"} ·{" "}
            {ROLE_LABELS[role]} · 数据来自本地数据库实时统计
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild>
            <Link to="/assets/new">
              <Plus className="mr-1.5 size-4" />
              新增设备
            </Link>
          </Button>
          {isManager ? (
            <Button asChild variant="outline">
              <Link to="/bookings">
                <CalendarDays className="mr-1.5 size-4" />
                处理预约
              </Link>
            </Button>
          ) : (
            <Button asChild variant="outline">
              <Link to="/bookings/new">
                <CalendarDays className="mr-1.5 size-4" />
                申请预约
              </Link>
            </Button>
          )}
          {isManager ? (
            <Button asChild variant="outline">
              <Link to="/scanner">
                <ScanLine className="mr-1.5 size-4" />
                扫码借还
              </Link>
            </Button>
          ) : null}
          {isAdmin ? (
            <Button asChild variant="outline">
              <Link to="/settings/team">
                <Users className="mr-1.5 size-4" />
                邀请成员
              </Link>
            </Button>
          ) : null}
        </div>
      </section>

      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          title="设备总数"
          value={totalAssets.toLocaleString("zh-CN")}
          hint={`${categoriesCount} 个分类`}
          icon={Package}
          href="/assets"
        />
        <KpiCard
          title="设备总价值"
          value={money}
          hint="不含已归档设备"
          icon={Warehouse}
          href="/reports"
        />
        <KpiCard
          title="团队成员"
          value={teamMembersCount.toLocaleString("zh-CN")}
          hint="当前工作空间"
          icon={Users}
          href={isAdmin ? "/settings/team" : "/assets"}
        />
        <KpiCard
          title="存放位置"
          value={locationsCount.toLocaleString("zh-CN")}
          hint={`${categoriesCount} 个设备分类`}
          icon={CalendarDays}
          href="/locations"
        />
      </section>

      <section className="grid gap-4 lg:grid-cols-3">
        <BookingStat
          title="进行中的借用"
          value={activeBookings.length}
          tone="blue"
          href="/bookings?status=ONGOING"
        />
        <BookingStat
          title="即将开始的预约"
          value={upcomingBookings.length}
          tone="orange"
          href="/bookings?status=RESERVED"
        />
        <BookingStat
          title="已超期"
          value={overdueBookings.length}
          tone="red"
          href="/bookings?status=OVERDUE"
          alert={overdueBookings.length > 0}
        />
      </section>

      {showsChecklist && checklistOptions ? (
        <Card className="border-orange-100 bg-orange-50/40">
          <CardHeader>
            <CardTitle className="text-base">开始使用菠萝</CardTitle>
            <CardDescription>
              完成下面几步，让工作空间具备完整的设备预约与借还能力。
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {[
              { done: checklistOptions.hasAssets, label: "登记第一台设备", href: "/assets/new" },
              { done: checklistOptions.hasCategories, label: "建立设备分类", href: "/categories/new" },
              { done: checklistOptions.hasTeamMembers, label: "邀请团队成员", href: "/settings/team" },
              { done: checklistOptions.hasCustodies, label: "分配设备保管人", href: "/assets" },
            ].map((step) => (
              <Link
                key={step.label}
                to={step.href}
                className="flex items-center justify-between rounded-lg border bg-white px-3 py-2 text-sm transition hover:border-primary/40"
              >
                <span className={step.done ? "text-muted-foreground line-through" : ""}>
                  {step.label}
                </span>
                <span className="text-xs text-primary">{step.done ? "已完成" : "去完成"}</span>
              </Link>
            ))}
          </CardContent>
        </Card>
      ) : null}

      <section className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <div>
              <CardTitle className="text-base">最近预约与借用</CardTitle>
              <CardDescription>进行中与即将开始的预约</CardDescription>
            </div>
            <Button asChild variant="ghost" size="sm">
              <Link to="/bookings">
                查看全部 <ArrowRight className="ml-1 size-4" />
              </Link>
            </Button>
          </CardHeader>
          <CardContent>
            {recentBookings.length > 0 ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>预约名称</TableHead>
                    <TableHead>保管人</TableHead>
                    <TableHead>开始时间</TableHead>
                    <TableHead>状态</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {recentBookings.map((booking) => (
                    <TableRow key={booking.id}>
                      <TableCell>
                        <Link
                          to={`/bookings/${booking.id}/overview`}
                          className="font-medium text-gray-900 hover:text-primary"
                        >
                          {booking.name}
                        </Link>
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {getBookingCustodianName(booking)}
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        <DateS date={booking.from} includeTime />
                      </TableCell>
                      <TableCell>
                        <BookingStatusBadge status={booking.status} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : (
              <EmptyState
                title="还没有预约记录"
                description="从设备详情页或预约管理创建第一条预约。"
                href="/bookings/new"
                action="新建预约"
              />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">设备状态分布</CardTitle>
            <CardDescription>共 {statusTotal} 台在库设备</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {statusData.length > 0 ? (
              statusData.map((item) => {
                const percent = statusTotal
                  ? Math.round((item.assets / statusTotal) * 100)
                  : 0;
                return (
                  <div key={item.status}>
                    <div className="mb-1.5 flex items-center justify-between text-sm">
                      <span className="text-gray-700">{STATUS_LABELS[item.status] ?? item.status}</span>
                      <span className="text-muted-foreground">
                        {item.assets} 台 · {percent}%
                      </span>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-gray-100">
                      <div
                        className="h-full rounded-full bg-primary"
                        style={{ width: `${Math.max(percent, item.assets > 0 ? 4 : 0)}%` }}
                      />
                    </div>
                  </div>
                );
              })
            ) : (
              <p className="text-sm text-muted-foreground">暂无设备状态数据。</p>
            )}
          </CardContent>
        </Card>
      </section>

      <Card>
        <CardHeader className="flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle className="text-base">最新登记设备</CardTitle>
            <CardDescription>最近加入当前工作空间的设备</CardDescription>
          </div>
          <Button asChild variant="ghost" size="sm">
            <Link to="/assets">
              设备列表 <ArrowRight className="ml-1 size-4" />
            </Link>
          </Button>
        </CardHeader>
        <CardContent className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {newAssets.length > 0 ? (
            newAssets.slice(0, 6).map((asset) => (
              <Link
                key={asset.id}
                to={`/assets/${asset.id}`}
                className="flex items-center gap-3 rounded-lg border p-3 transition hover:border-primary/40"
              >
                <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-orange-50 text-primary">
                  <Package className="size-5" />
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium text-gray-900">
                    {asset.title}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {asset.category?.name ?? "未分类"} ·{" "}
                    <DateS date={asset.createdAt} />
                  </span>
                </span>
              </Link>
            ))
          ) : (
            <p className="text-sm text-muted-foreground">还没有登记设备。</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

const STATUS_LABELS: Record<string, string> = {
  AVAILABLE: "可借出",
  "Available": "可借出",
  IN_CUSTODY: "保管中",
  "In custody": "保管中",
  CHECKED_OUT: "已借出",
  "已借出": "已借出",
};

function BookingStatusBadge({ status }: { status: string }) {
  const map: Record<string, { label: string; className: string }> = {
    DRAFT: { label: "草稿", className: "bg-gray-100 text-gray-700" },
    RESERVED: { label: "已预约", className: "bg-blue-50 text-blue-700" },
    ONGOING: { label: "借用中", className: "bg-emerald-50 text-emerald-700" },
    OVERDUE: { label: "已超期", className: "bg-red-50 text-red-700" },
    COMPLETE: { label: "已完成", className: "bg-gray-100 text-gray-600" },
    ARCHIVED: { label: "已归档", className: "bg-gray-100 text-gray-500" },
    CANCELLED: { label: "已取消", className: "bg-gray-100 text-gray-500" },
  };
  const item = map[status] ?? { label: status, className: "bg-gray-100 text-gray-700" };
  return (
    <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${item.className}`}>
      {item.label}
    </span>
  );
}

function KpiCard({
  title,
  value,
  hint,
  icon: Icon,
  href,
}: {
  title: string;
  value: string;
  hint: string;
  icon: typeof Package;
  href: string;
}) {
  return (
    <Link to={href} className="block">
      <Card className="transition hover:border-primary/40 hover:shadow-sm">
        <CardContent className="flex items-start justify-between p-5">
          <div>
            <p className="text-xs font-medium text-muted-foreground">{title}</p>
            <p className="mt-2 text-2xl font-semibold tracking-tight text-gray-900">{value}</p>
            <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
          </div>
          <span className="grid size-10 place-items-center rounded-xl bg-orange-50 text-primary">
            <Icon className="size-5" />
          </span>
        </CardContent>
      </Card>
    </Link>
  );
}

function BookingStat({
  title,
  value,
  tone,
  href,
  alert,
}: {
  title: string;
  value: number;
  tone: "blue" | "orange" | "red";
  href: string;
  alert?: boolean;
}) {
  const tones = {
    blue: "bg-blue-50 text-blue-700",
    orange: "bg-orange-50 text-primary",
    red: "bg-red-50 text-red-700",
  };
  return (
    <Link to={href} className="block">
      <Card className="transition hover:border-primary/40">
        <CardContent className="flex items-center justify-between p-5">
          <div>
            <p className="text-sm text-muted-foreground">{title}</p>
            <p className="mt-1 text-2xl font-semibold text-gray-900">{value}</p>
          </div>
          <span className={`grid size-10 place-items-center rounded-full ${tones[tone]}`}>
            {alert ? <CircleAlert className="size-5" /> : <CalendarDays className="size-5" />}
          </span>
        </CardContent>
      </Card>
    </Link>
  );
}

function EmptyState({
  title,
  description,
  href,
  action,
}: {
  title: string;
  description: string;
  href: string;
  action: string;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
      <p className="text-sm font-medium text-gray-900">{title}</p>
      <p className="text-xs text-muted-foreground">{description}</p>
      <Button asChild size="sm" className="mt-2">
        <Link to={href}>{action}</Link>
      </Button>
    </div>
  );
}

export const ErrorBoundary = () => <ErrorContent />;
