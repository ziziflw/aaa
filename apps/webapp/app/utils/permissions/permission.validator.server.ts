import type { OrganizationRoles } from "@prisma/client";
import { pickWorkspaceGrants, roleHasPermission } from "@shelf/permissions";
import { db } from "~/database/db.server";

import type { PermissionAction, PermissionEntity } from "./permission.data";
import type { WorkspaceGrantSettings } from "./role-access";
import { ShelfError } from "../error";

export type PermissionSubject =
  | { roles?: undefined; workspace?: undefined }
  | {
      roles: OrganizationRoles[] | undefined;
      workspace: WorkspaceGrantSettings | null;
    };

export type PermissionCheckProps = {
  organizationId: string;
  userId: string;
  action: PermissionAction;
  entity: PermissionEntity;
  matrixOnly?: boolean;
} & PermissionSubject;

function describeCheck(params: PermissionCheckProps) {
  return {
    ...params,
    workspace: params.workspace
      ? pickWorkspaceGrants(params.workspace)
      : params.workspace,
  };
}

export async function hasPermission(
  params: PermissionCheckProps
): Promise<boolean> {
  const { userId, entity, action, organizationId, matrixOnly } = params;
  let { roles, workspace } = params;

  try {
    if (!roles || !Array.isArray(roles)) {
      const userOrg = await db.userOrganization.findFirst({
        where: { userId, organizationId },
        select: {
          roles: true,
          organization: { select: { managersCanEditAssets: true } },
        },
      });

      if (!userOrg) {
        throw new ShelfError({
          cause: null,
          message: `User doesn't belong to organization`,
          status: 403,
          additionalData: { userId, organizationId },
          label: "Permission",
        });
      }

      roles = userOrg.roles;
      workspace = userOrg.organization;
    }

    return roleHasPermission({
      roles,
      entity,
      action,
      workspace,
      matrixOnly,
    });
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: "Error while checking permission",
      additionalData: describeCheck(params),
      label: "Permission",
    });
  }
}

export const validatePermission = async (props: PermissionCheckProps) => {
  const res = await hasPermission(props);

  if (!res) {
    throw new ShelfError({
      cause: null,
      title: "无权访问",
      message: `你没有权限执行此操作`,
      additionalData: describeCheck(props),
      status: 403,
      label: "Permission",
      shouldBeCaptured: false,
    });
  }
  return true;
};
