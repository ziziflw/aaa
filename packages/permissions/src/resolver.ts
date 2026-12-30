import { Role2PermissionMap } from "./matrix";
import type { PermissionAction, PermissionEntity } from "./vocabulary";
import type { WorkspaceGrantSettings } from "./workspace-grants";
import { workspaceGrantedActions } from "./workspace-grants";

export function roleHasPermission({
  roles,
  entity,
  action,
  workspace,
  matrixOnly = false,
}: {
  roles: readonly string[] | undefined;
  entity: PermissionEntity | `${PermissionEntity}`;
  action:
    | PermissionAction
    | `${PermissionAction}`
    | readonly (PermissionAction | `${PermissionAction}`)[];
  workspace?: WorkspaceGrantSettings | null;
  matrixOnly?: boolean;
}): boolean {
  if (!roles?.length) return false;

  if (roles.includes("ADMIN") || roles.includes("OWNER")) return true;

  const actionsToCheck: readonly string[] =
    typeof action === "string" ? [action] : action;

  const switches = matrixOnly ? null : workspace;

  return roles.some((role) => {
    const entityPermMap = (
      Role2PermissionMap as Partial<
        Record<string, Record<string, PermissionAction[]>>
      >
    )[role];
    if (!entityPermMap) return false;
    const granted: readonly string[] = [
      ...(entityPermMap[entity] ?? []),
      ...workspaceGrantedActions({ role, entity, workspace: switches }),
    ];
    return granted.some((permission) => actionsToCheck.includes(permission));
  });
}
