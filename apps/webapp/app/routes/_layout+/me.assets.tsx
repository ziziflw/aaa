import { data, type LoaderFunctionArgs } from "react-router";
import { AssetsList } from "~/components/assets/assets-index/assets-list";
import { getUserAssetsTabLoaderData } from "~/modules/asset/service.server";
import { appendToMetaTitle } from "~/utils/append-to-meta-title";
import { makeShelfError } from "~/utils/error";
import { payload, error } from "~/utils/http.server";
import {
  PermissionAction,
  PermissionEntity,
} from "~/utils/permissions/permission.data";
import { requirePermission } from "~/utils/roles.server";

/**
 * Handle is used for properly displaying columns in AssetsList
 */
export const handle = {
  name: "me.assets",
};
export const meta = () => [{ title: appendToMetaTitle("My assets") }];

export async function loader({ request, context }: LoaderFunctionArgs) {
  const authSession = context.getSession();
  const userId = authSession.userId;

  try {
    const { organizationId, access } = await requirePermission({
      userId,
      request,
      entity: PermissionEntity.asset,
      action: PermissionAction.read,
    });

    const { headers, ...loaderData } = await getUserAssetsTabLoaderData({
      // Viewer and subject are the same person on this route — but they are
      // still passed separately, because the helper narrows the custodian
      // filter it injects against `viewerId`.
      userId,
      viewerId: userId,
      canSeeAllCustody: access.custody.seeAll,
      request,
      organizationId,
      // “我的设备”同时显示当前用户创建的和分配给当前用户的设备。
      includeCreatedAssets: true,
    });

    return data(payload(loaderData), { headers });
  } catch (cause) {
    const reason = makeShelfError(cause, { userId });
    throw data(error(reason), { status: reason.status });
  }
}

export default function MyAssets() {
  return (
    <AssetsList
      disableTeamMemberFilter
      disableBulkActions
      customEmptyStateContent={{
        title: "暂无设备",
        text: "你还没有创建任何设备，也没有设备分配给你。",
      }}
    />
  );
}
