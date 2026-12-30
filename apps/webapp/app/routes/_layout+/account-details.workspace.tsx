import type { LoaderFunctionArgs } from "react-router";
import { Link, Outlet, redirect } from "react-router";
import { ErrorContent } from "~/components/errors";
import {
  getPineappleRole,
  isManagerLike,
} from "~/components/pineapple/role";
import { getSelectedOrganization } from "~/modules/organization/context.server";
import { appendToMetaTitle } from "~/utils/append-to-meta-title";

export const meta = () => [{ title: appendToMetaTitle("Workspaces") }];

export const handle = {
  breadcrumb: () => <Link to="/account-details/workspace">工作空间</Link>,
};

export async function loader({ context, request }: LoaderFunctionArgs) {
  const { userId } = context.getSession();
  const { organizationId, userOrganizations } = await getSelectedOrganization({
    userId,
    request,
  });
  const roles = userOrganizations.find(
    (membership) => membership.organizationId === organizationId
  )?.roles;

  if (!isManagerLike(getPineappleRole(roles))) {
    throw redirect("/account-details/general");
  }

  return null;
}

export default function WorkspacesIndex() {
  return <Outlet />;
}

export const ErrorBoundary = () => <ErrorContent />;
