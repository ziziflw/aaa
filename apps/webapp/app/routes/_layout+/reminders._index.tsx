import { data } from "react-router";
import type {
  MetaFunction,
  LoaderFunctionArgs,
  ActionFunctionArgs,
} from "react-router";
import RemindersTable from "~/components/asset-reminder/reminders-table";
import Header from "~/components/layout/header";
import type { HeaderData } from "~/components/layout/header/types";
import { getPaginatedAndFilterableReminders } from "~/modules/asset-reminder/service.server";
import {
  REMINDER_INTENT_PERMISSION,
  readReminderIntent,
  resolveRemindersActions,
} from "~/modules/asset-reminder/utils.server";
import { getOrganizationTierLimit } from "~/modules/tier/service.server";
import { appendToMetaTitle } from "~/utils/append-to-meta-title";
import { makeShelfError } from "~/utils/error";
import { payload, error } from "~/utils/http.server";
import {
  PermissionAction,
  PermissionEntity,
} from "~/utils/permissions/permission.data";
import { requirePermission } from "~/utils/roles.server";
import { canUseRecurringReminders } from "~/utils/subscription.server";

export async function loader({ context, request }: LoaderFunctionArgs) {
  const authSession = context.getSession();
  const { userId } = authSession;

  try {
    const { organizationId, organizations } = await requirePermission({
      userId,
      request,
      entity: PermissionEntity.assetReminders,
      action: PermissionAction.read,
    });

    const [
      { page, perPage, reminders, totalPages, totalReminders, search },
      tierLimit,
    ] = await Promise.all([
      getPaginatedAndFilterableReminders({
        organizationId,
        request,
      }),
      getOrganizationTierLimit({ organizationId, organizations }),
    ]);

    const header: HeaderData = { title: "Reminders" };
    const modelName = {
      singular: "提醒",
      plural: "提醒",
    };

    return payload({
      header,
      modelName,
      items: reminders,
      totalItems: totalReminders,
      page,
      perPage,
      totalPages,
      searchFieldLabel: "搜索提醒",
      searchFieldTooltip: {
        title: "搜索提醒",
        text: "可按提醒名称、提醒内容、设备名称或团队成员姓名搜索。多个关键词用逗号（,）分隔表示“或”关系。例如搜索“笔记本, 维护”会找到匹配任一关键词的提醒。",
      },
      search,
      canUseRecurringReminders: canUseRecurringReminders(tierLimit),
    });
  } catch (cause) {
    const reason = makeShelfError(cause, { userId });
    throw data(error(reason), { status: reason.status });
  }
}

export async function action({ context, request }: ActionFunctionArgs) {
  const authSession = context.getSession();
  const userId = authSession.userId;

  try {
    // Editing and deleting a reminder have their own permissions.
    const intent = await readReminderIntent(request);
    const { organizationId, organizations } = await requirePermission({
      userId,
      request,
      entity: PermissionEntity.assetReminders,
      action: REMINDER_INTENT_PERMISSION[intent],
    });

    return await resolveRemindersActions({
      request,
      organizationId,
      organizations,
      userId,
    });
  } catch (cause) {
    const reason = makeShelfError(cause, { userId });
    return data(error(reason), { status: reason.status });
  }
}

export const meta: MetaFunction<typeof loader> = ({ data }) => [
  { title: appendToMetaTitle(data?.header.title) },
];

export default function Reminders() {
  return (
    <>
      <Header
        subHeading={
          <>
            To create a new reminder, navigate to the asset of your choice and
            use <b>{"Actions > Set Reminder"}</b>
          </>
        }
      />
      <RemindersTable />
    </>
  );
}
