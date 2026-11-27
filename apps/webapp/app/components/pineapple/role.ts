/**
 * 菠萝角色模型：把 Shelf 的组织角色映射为中文操作端身份。
 * 角色枚举仍来自数据库，此处只做展示与菜单分层，不参与服务端鉴权。
 */

export type PineappleRole =
  | "OWNER"
  | "ADMIN"
  | "MANAGER"
  | "BASE"
  | "SELF_SERVICE";

export const ROLE_LABELS: Record<PineappleRole, string> = {
  OWNER: "工作空间所有者",
  ADMIN: "工作空间管理员",
  MANAGER: "设备管理员",
  BASE: "普通用户",
  SELF_SERVICE: "自助用户",
};

export const ROLE_SHORT_LABELS: Record<PineappleRole, string> = {
  OWNER: "所有者",
  ADMIN: "管理员",
  MANAGER: "设备管理员",
  BASE: "普通用户",
  SELF_SERVICE: "自助用户",
};

/** 取当前工作空间中权限最高的角色。 */
export function getPineappleRole(roles?: string[] | null): PineappleRole {
  const set = new Set(roles ?? []);
  if (set.has("OWNER")) return "OWNER";
  if (set.has("ADMIN")) return "ADMIN";
  if (set.has("MANAGER")) return "MANAGER";
  if (set.has("SELF_SERVICE")) return "SELF_SERVICE";
  return "BASE";
}

export function isAdminLike(role: PineappleRole) {
  return role === "OWNER" || role === "ADMIN";
}

export function isManagerLike(role: PineappleRole) {
  return isAdminLike(role) || role === "MANAGER";
}
