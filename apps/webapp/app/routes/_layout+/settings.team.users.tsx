import { useMemo } from "react";
import type { InviteStatuses } from "@prisma/client";
import type { ColumnDef } from "@tanstack/react-table";
import type {
  ActionFunctionArgs,
  LoaderFunctionArgs,
  MetaFunction,
} from "react-router";
import {
  data,
  redirect,
  Link,
  Outlet,
  useLoaderData,
  useMatches,
} from "react-router";
import ContextualModal from "~/components/layout/contextual-modal";
import type { HeaderData } from "~/components/layout/header/types";
import { ListContentWrapper } from "~/components/list/content-wrapper";
import { Filters } from "~/components/list/filters";
import { DataTable } from "~/components/pineapple/data-table/data-table";
import { DataTableColumnHeader } from "~/components/pineapple/data-table/data-table-column-header";
import { Pagination } from "~/components/pineapple/page-ui";
import type { PineappleRole } from "~/components/pineapple/role";
import { ROLE_LABELS } from "~/components/pineapple/role";
import ImportUsersDialog from "~/components/settings/import-users-dialog/import-users-dialog";
import InviteUserDialog from "~/components/settings/invite-user-dialog";
import { ROLES_HELP_URL } from "~/components/settings/roles-help-link";
import TransferOwnershipButton from "~/components/settings/transfer-ownership-button";
import { Button } from "~/components/shared/button";

import { SSOUserBadge } from "~/components/user/sso-user-badge";
import { TeamUsersActionsDropdown } from "~/components/workspace/users-actions-dropdown";
import { useOrganizationRoles } from "~/hooks/use-organization-roles";
import type { TeamMembersWithUserOrInvite } from "~/modules/settings/service.server";
import { getPaginatedAndFilterableSettingUsers } from "~/modules/settings/service.server";
import type { RouteHandleWithName } from "~/modules/types";
import { resolveUserAction } from "~/modules/user/utils.server";
import { appendToMetaTitle } from "~/utils/append-to-meta-title";
import { makeShelfError } from "~/utils/error";
import { computeHasActiveFilters } from "~/utils/filter-params";
import { error, getCurrentSearchParams } from "~/utils/http.server";
import {
  PermissionAction,
  PermissionEntity,
} from "~/utils/permissions/permission.data";
import { userHasPermission } from "~/utils/permissions/permission.validator.client";
import { ROLE_POLICIES } from "~/utils/permissions/role-access";
import { requirePermission } from "~/utils/roles.server";
import { tw } from "~/utils/tw";
import { SHOW_DESCRIPTIVE_TEXT } from "~/utils/ui-visibility";

export async function loader({ request, context }: LoaderFunctionArgs) {
  const authSession = context.getSession();
  const { userId } = authSession;

  try {
    /**
     * requirePermission already fetches the current organization via
     * ORGANIZATION_SELECT_FIELDS, so we reuse it instead of making a
     * separate db.organization.findFirst() call.
     */
    const { organizationId, currentOrganization: organization } =
      await requirePermission({
        userId,
        request,
        entity: PermissionEntity.teamMember,
        action: PermissionAction.read,
      });

    /**
     * Personal workspaces can't manage registered users. Send them to the Team
     * page (which explains how to upgrade) instead of a contextless redirect.
     */
    if (organization?.type === "PERSONAL") {
      return redirect("/settings/team/nrm");
    }

    const searchParams = getCurrentSearchParams(request);
    const hasActiveFilters = computeHasActiveFilters(searchParams);

    const { page, perPage, search, items, totalItems, totalPages } =
      await getPaginatedAndFilterableSettingUsers({
        organizationId,
        request,
      });

    const header: HeaderData = {
      title: `团队设置 - ${organization.name}`,
    };

    const modelName = {
      singular: "成员",
      plural: "成员",
    };

    return {
      header,
      items,
      totalItems,
      page,
      perPage,
      search,
      totalPages,
      modelName,
      hasActiveFilters,
      organization,
      searchFieldLabel: "按姓名或邮箱搜索",
      searchFieldTooltip: {
        title: "搜索团队成员",
        text: "按名、姓或邮箱搜索团队成员。",
      },
    };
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
    const { organizationId, access } = await requirePermission({
      userId,
      request,
      entity: PermissionEntity.teamMember,
      action: PermissionAction.update,
    });

    return await resolveUserAction(request, organizationId, userId, access);
  } catch (cause) {
    const reason = makeShelfError(cause, { userId });
    return data(error(reason), { status: reason.status });
  }
}

export const handle = {
  name: "settings.team.users",
  breadcrumb: () => <Link to="/settings/team">团队</Link>,
};

export default function UserTeamSetting() {
  const { items, page, totalPages, totalItems } =
    useLoaderData<typeof loader>();
  /**
   * We have 4 cases when we should render index:
   * 1. When we are on the index route
   * 2. When we are on the .new route - the reason we do this is because we want to have the .new modal overlaying the index.
   * 3. When we are on the assets.$assetId.bookings page
   * 4. When we are on the settings.team.users.$userId.bookings
   */
  const matches = useMatches();
  const currentRoute: RouteHandleWithName = matches[matches.length - 1];
  const allowedRoutes = [
    "settings.team.users", // users index
    "settings.team.invites.invite-user", // invite user modal
  ];

  const shouldRenderIndex = allowedRoutes.includes(currentRoute?.handle?.name);

  const roles = useOrganizationRoles();
  /* Importing users sends invites too, so both buttons need the invite grant. */
  const canInviteUsers = userHasPermission({
    roles,
    entity: PermissionEntity.teamMember,
    action: PermissionAction.create,
  });
  const canUpdateTeamMembers = userHasPermission({
    roles,
    entity: PermissionEntity.teamMember,
    action: PermissionAction.update,
  });

  const columns: ColumnDef<TeamMembersWithUserOrInvite>[] = [
    {
      accessorKey: "name",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="成员" />
      ),
      cell: ({ row }) => {
        const item = row.original;
        return item.status === "ACCEPTED" ? (
          <Link to={`${item.id}/assets`} className="block">
            <TeamMemberDetails details={item} />
          </Link>
        ) : (
          <TeamMemberDetails details={item} />
        );
      },
    },
    {
      accessorKey: "custodies",
      header: "保管数量",
      cell: ({ row }) => row.original.custodies || 0,
    },
    {
      accessorKey: "role",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title="角色" />
      ),
      cell: ({ row }) =>
        ROLE_LABELS[row.original.roleEnum as PineappleRole] ??
        row.original.role,
    },
    {
      accessorKey: "status",
      header: "状态",
      cell: ({ row }) => <InviteStatusBadge status={row.original.status} />,
    },
    {
      id: "actions",
      header: () => <div className="text-right">操作</div>,
      cell: ({ row }) => {
        const item = row.original;
        return canUpdateTeamMembers &&
          !ROLE_POLICIES[item.roleEnum].membership.ownsWorkspace ? (
          <div className="text-right">
            <TeamUsersActionsDropdown
              inviteStatus={item.status}
              userId={item.userId}
              name={item.name}
              email={item.email}
              isSSO={item.sso || false}
              role={item.role}
              roleEnum={item.roleEnum}
              roles={item.roles}
            />
          </div>
        ) : null;
      },
    },
  ];

  return shouldRenderIndex ? (
    <div>
      <ContextualModal />

      {SHOW_DESCRIPTIVE_TEXT ? (
        <p className="mb-6 text-xs text-gray-600">
          用户默认使用邮箱登录，可接收提醒并执行权限允许的操作。查看
          <Link to={ROLES_HELP_URL} target="_blank" className="underline">
            角色权限说明
          </Link>
          。
        </p>
      ) : null}

      <ListContentWrapper>
        {/* innerWrapperClassName: the search wrapper defaults to w-full, which
        squeezes the actions slot to leftovers. Content-size it on md+ so the
        three action buttons get the actual free space. */}
        <Filters innerWrapperClassName="md:w-auto">
          {/* Three buttons don't always fit one row: stack them full-width on
          mobile, and let the row wrap on tighter md screens. The container owns
          the spacing and the stretch - children must NOT add their own `mt-*`
          or `w-full`, or the gaps stop being uniform. */}
          <div className="flex w-full flex-col gap-2 md:w-auto md:flex-row md:flex-wrap md:items-center md:justify-end">
            <TransferOwnershipButton />
            {canInviteUsers ? (
              <>
                <ImportUsersDialog />
                <InviteUserDialog
                  trigger={
                    <Button type="button" variant="primary">
                      <span className="whitespace-nowrap">邀请成员</span>
                    </Button>
                  }
                />
              </>
            ) : null}
          </div>
        </Filters>

        {items.length > 0 ? (
          <DataTable columns={columns} data={items} showPagination={false} />
        ) : (
          <div className="p-8 text-center text-sm text-muted-foreground">
            暂无团队成员。
          </div>
        )}
        <Pagination
          page={page}
          totalPages={totalPages}
          totalItems={totalItems}
          basePath="/settings/team/users"
        />
      </ListContentWrapper>
    </div>
  ) : (
    <Outlet />
  );
}

const InviteStatusBadge = ({ status }: { status: InviteStatuses }) => {
  const colorClasses = useMemo(() => {
    switch (status) {
      case "PENDING":
        return "bg-gray-200 text-gray-700";
      case "ACCEPTED":
        return "bg-success-50 text-success-700";
      case "REJECTED":
        return "bg-error-50 text-error-700";
      default:
        return "bg-gray-200 text-gray-700";
    }
  }, [status]);

  return (
    <span
      className={tw(
        "inline-flex justify-center rounded-2xl bg-gray-100 px-2 py-[2px] text-center text-[12px] font-medium text-gray-700",
        colorClasses
      )}
    >
      <span>
        {status === "ACCEPTED"
          ? "已接受"
          : status === "PENDING"
          ? "已邀请"
          : status === "REJECTED"
          ? "已拒绝"
          : status}
      </span>
    </span>
  );
};

const TeamMemberDetails = ({
  details,
}: {
  details: TeamMembersWithUserOrInvite;
}) => (
  <div className="flex justify-between gap-3 p-4 md:justify-normal md:px-6">
    <div className="flex items-center gap-3">
      <div className="flex size-12 shrink-0 items-center justify-center">
        <img src={details.img} alt="custodian" className="size-10 rounded" />
      </div>
      <div className="min-w-[130px]">
        <span className="word-break mb-1 block font-medium">
          {details.name}
        </span>

        <div>
          {details.email}
          <SSOUserBadge sso={details.sso} userId={details.id} />
        </div>
      </div>
    </div>
  </div>
);
