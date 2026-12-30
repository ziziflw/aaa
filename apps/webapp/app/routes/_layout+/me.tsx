import type { MetaArgs, LoaderFunctionArgs } from "react-router";
import { data, Outlet, useLoaderData } from "react-router";
import Header from "~/components/layout/header";
import HorizontalTabs from "~/components/layout/horizontal-tabs";
import type { Item } from "~/components/layout/horizontal-tabs/types";
import { Button } from "~/components/shared/button";
import { UserSubheading } from "~/components/user/user-subheading";
import { useOrganizationRoles } from "~/hooks/use-organization-roles";
import { getUserWithContact } from "~/modules/user/service.server";
import { appendToMetaTitle } from "~/utils/append-to-meta-title";
import { makeShelfError } from "~/utils/error";
import { payload, error } from "~/utils/http.server";
import {
  PermissionAction,
  PermissionEntity,
} from "~/utils/permissions/permission.data";
import { userHasPermission } from "~/utils/permissions/permission.validator.client";
import { SHOW_PROFILE_NOTES } from "~/utils/ui-visibility";
import { resolveUserDisplayName } from "~/utils/user";

export async function loader({ context }: LoaderFunctionArgs) {
  const authSession = context.getSession();
  const userId = authSession.userId;

  try {
    const user = await getUserWithContact(userId);

    const userName = resolveUserDisplayName(user);

    const header = { title: userName };

    return payload({ header, user, userName });
  } catch (cause) {
    const reason = makeShelfError(cause, { userId });
    throw data(error(reason), { status: reason.status });
  }
}

export const handle = {
  breadcrumb: () => "我的资料",
};

export function meta({ data }: MetaArgs<typeof loader>) {
  return [{ title: data ? appendToMetaTitle(data.header.title) : "" }];
}

export default function Me() {
  const { user } = useLoaderData<typeof loader>();
  const roles = useOrganizationRoles();

  /* Notes tab is hidden for now via SHOW_PROFILE_NOTES. When shown, it is
   * only visible to ADMIN/OWNER roles and lists notes on the user's profile. */
  const canReadNotes =
    SHOW_PROFILE_NOTES &&
    userHasPermission({
      roles,
      entity: PermissionEntity.teamMemberNote,
      action: PermissionAction.read,
    });

  const TABS: Item[] = [
    { to: "assets", content: "设备" },
    { to: "bookings", content: "预约" },
    ...(canReadNotes ? [{ to: "notes", content: "备注" }] : []),
  ];

  return (
    <>
      <Header
        slots={{
          "left-of-title": (
            <img
              src={
                user.profilePicture ?? "/static/images/asset-placeholder.jpg"
              }
              alt="team-member"
              className="mr-4 size-14 rounded"
            />
          ),
          "right-of-title": (
            <Button
              variant="secondary"
              icon="pen"
              to={`/account-details/general`}
              className={"ml-auto"}
            >
              Edit
            </Button>
          ),
        }}
        subHeading={<UserSubheading user={user} />}
      />
      <HorizontalTabs items={TABS} className="mb-0" />
      <Outlet />
    </>
  );
}
