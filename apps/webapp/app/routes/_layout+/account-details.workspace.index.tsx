import type { ReactNode } from "react";
import { TierId } from "@prisma/client";
import type { Organization } from "@prisma/client";
import type { LoaderFunctionArgs } from "react-router";
import type { MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import { data } from "react-router";
import ContextualModal from "~/components/layout/contextual-modal";
import { ListHeader } from "~/components/list/list-header";
import { ListItem } from "~/components/list/list-item";
import { CrispButton } from "~/components/marketing/crisp";
import { UpgradeMessage } from "~/components/marketing/upgrade-message";
import { Badge } from "~/components/shared/badge";
import { Button } from "~/components/shared/button";
import { Image } from "~/components/shared/image";
import { UserBadge } from "~/components/shared/user-badge";
import { Table, Td, Th } from "~/components/table";
import { WorkspaceActionsDropdown } from "~/components/workspace/workspace-actions-dropdown";
import { db } from "~/database/db.server";
import { useUserData } from "~/hooks/use-user-data";
import { getSelectedOrganization } from "~/modules/organization/context.server";
import { getUserTierLimit } from "~/modules/tier/service.server";
import { appendToMetaTitle } from "~/utils/append-to-meta-title";
import { ShelfError, makeShelfError } from "~/utils/error";
import { payload, error } from "~/utils/http.server";
import { isPersonalOrg } from "~/utils/organization";
import { canCreateMoreOrganizations } from "~/utils/subscription.server";
import { tw } from "~/utils/tw";
import type { UserNameFields } from "~/utils/user";

export async function loader({ context, request }: LoaderFunctionArgs) {
  const authSession = context.getSession();
  const { userId } = authSession;

  try {
    // Every user can see this view for themseleves, so we dont have to manage any permissions here
    const { organizationId } = await getSelectedOrganization({
      userId: authSession.userId,
      request,
    });

    const user = await db.user
      .findUniqueOrThrow({
        where: {
          id: userId,
        },
        select: {
          firstName: true,
          displayName: true,
          sso: true,
          tier: true,
          userOrganizations: {
            include: {
              organization: {
                include: {
                  _count: {
                    select: {
                      // Active inventory: archived assets are out of service.
                      assets: { where: { archivedAt: null } },
                      members: true,
                      locations: true,
                    },
                  },
                  owner: {
                    select: {
                      id: true,
                      firstName: true,
                      lastName: true,
                      displayName: true,
                      profilePicture: true,
                    },
                  },
                },
              },
            },
          },
        },
      })
      .catch((cause) => {
        throw new ShelfError({
          cause,
          title: "未找到用户",
          message:
            "你尝试访问的用户不存在，或你没有权限访问该用户。",
          additionalData: { userId, organizationId },
          label: "Settings",
        });
      });

    const modelName = {
      singular: "工作空间",
      plural: "工作空间",
    };

    /** Get the organizations visible to this user.
     * SSO users never see their personal workspace. */
    const allOrganizations = user.userOrganizations.map((r) => r.organization);
    const organizations = user.sso
      ? allOrganizations.filter((o) => o.type !== "PERSONAL")
      : allOrganizations;
    /** Get the tier limit */
    const tierLimit = await getUserTierLimit(userId);

    return payload({
      userId,
      tier: user.tier,
      tierLimit,
      currentOrganizationId: organizationId,
      canCreateMoreOrganizations: canCreateMoreOrganizations({
        tierLimit: tierLimit,
        totalOrganizations: organizations.filter((o) => o.owner.id === userId)
          .length,
      }),
      items: organizations,
      totalItems: organizations.length,
      modelName,
      title: "工作空间",
    });
  } catch (cause) {
    const reason = makeShelfError(cause, { userId });
    throw data(error(reason), { status: reason.status });
  }
}

export const meta: MetaFunction<typeof loader> = ({ data }) => [
  { title: data ? appendToMetaTitle(data.title) : "" },
];

export default function WorkspacePage() {
  const {
    items: organizations,
    canCreateMoreOrganizations,
    tier,
    tierLimit,
  } = useLoaderData<typeof loader>();
  const user = useUserData();

  let upgradeMessage: string | ReactNode = (
    <>
      你当前最多可以创建 {tierLimit.maxOrganizations} 个工作空间。如果需要创建超过{" "}
      {tierLimit.maxOrganizations - 1} 个团队工作空间，请联系
      <CrispButton variant="link">销售</CrispButton>。
    </>
  );
  if (tier.id === TierId.free || tier.id === TierId.tier_1) {
    upgradeMessage = (
      <>
        当前套餐不支持创建工作空间。
        <UpgradeMessage />
      </>
    );
  }

  return (
    <div>
      <div className="w-full">
        <div className="mb-2.5 flex items-center justify-between bg-white md:rounded md:border md:border-gray-200 md:px-6 md:py-5">
          <h2 className=" text-lg text-gray-900">工作空间</h2>

          <Button
            to="new"
            role="link"
            aria-label="新建工作空间"
            data-test-id="createNewWorkspaceButton"
            variant="primary"
            disabled={
              !canCreateMoreOrganizations
                ? {
                    reason: upgradeMessage,
                  }
                : false
            }
          >
            新建工作空间
          </Button>
        </div>
        <div className="flex-1 overflow-x-auto rounded border bg-white">
          <Table>
            <ListHeader>
              <Th className="whitespace-nowrap">所有者</Th>
              <Th className="whitespace-nowrap">类型</Th>
              <Th className="whitespace-nowrap">设备数量</Th>
              <Th className="whitespace-nowrap">位置数量</Th>
              <Th className="whitespace-nowrap">成员数量</Th>
              <Th className="whitespace-nowrap">操作</Th>
            </ListHeader>
            <tbody>
              {organizations.map((org) => (
                <ListItem item={org} key={org.id}>
                  <OrganizationRow
                    item={{
                      id: org.id,
                      name:
                        org.type === "PERSONAL"
                          ? user?.firstName
                            ? `${user.firstName} 的个人工作空间`
                            : "个人工作空间"
                          : org.name,
                      image:
                        org.type === "PERSONAL"
                          ? user?.profilePicture ||
                            "/static/images/default_pfp.jpg"
                          : org?.imageId || undefined,
                      _count: org._count,
                      type: org.type,
                      owner: org.owner,
                      enabledSso: org.enabledSso,
                      updatedAt: new Date(org.updatedAt),
                    }}
                  />
                </ListItem>
              ))}
            </tbody>
          </Table>
        </div>
      </div>

      <ContextualModal />
    </div>
  );
}

const OrganizationRow = ({
  item,
}: {
  item: Pick<
    Organization,
    "id" | "name" | "type" | "updatedAt" | "enabledSso"
  > & {
    image: string | undefined; // We dont pick that one as sometimes we send an id sometimes we send a placeholder
    _count: {
      assets: number | null;
      members: number | null;
      locations: number | null;
    };
    owner: UserNameFields & {
      id: string;
      profilePicture: string | null;
    };
  };
}) => {
  const { currentOrganizationId, userId } = useLoaderData<typeof loader>();
  return (
    <>
      <Td className="w-full p-0 md:p-0">
        <div className="flex justify-between gap-3 p-4 md:justify-normal md:px-6">
          <div className="flex items-center gap-3">
            <div className="flex size-12 items-center justify-center">
              {isPersonalOrg(item) ? (
                <img
                  src={item?.image || "/static/images/default_pfp.jpg"}
                  alt={`${item.name}`}
                  className="size-12 rounded-[4px] object-cover"
                />
              ) : (
                <Image
                  imageId={item?.image}
                  alt={`${item.name}`}
                  className={tw("size-12 rounded-[4px] object-cover")}
                  updatedAt={item?.updatedAt}
                />
              )}
            </div>
            <div className="flex flex-row items-center gap-2 md:flex-col md:items-start md:gap-0">
              <div className="font-medium">
                {item.name}
                {currentOrganizationId === item?.id ? (
                  <span className="ml-2">
                    <Badge color={"#0dec5d"} withDot={false}>
                      当前
                    </Badge>
                  </span>
                ) : null}
                {item.enabledSso && (
                  <span className="ml-2">
                    <Badge color={"#3ba361"} withDot={false}>
                      已启用 SSO
                    </Badge>
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
      </Td>
      <Td>
        <UserBadge user={item.owner} />
      </Td>

      <Td>
        {item.type === "PERSONAL"
          ? "个人"
          : item.type === "TEAM"
            ? "团队"
            : item.type}
      </Td>
      <Td>{item._count?.assets || 0}</Td>
      <Td>{item._count?.locations || 0}</Td>
      <Td>{item._count?.members || 0}</Td>
      <Td>
        {userId === item.owner.id && item.type !== "PERSONAL" ? (
          <WorkspaceActionsDropdown workspaceId={item.id} />
        ) : (
          " "
        )}
      </Td>
    </>
  );
};
