import { archivedAssetsLeftOut } from "@shelf/labels";
import { useAtomValue } from "jotai";
import type {
  ActionFunctionArgs,
  LinksFunction,
  LoaderFunctionArgs,
  MetaFunction,
} from "react-router";
import { data, redirect, useLoaderData } from "react-router";
import { dynamicTitleAtom } from "~/atoms/dynamic-title-atom";
import { BookingFormSchema } from "~/components/booking/forms/forms-schema";
import { NewBookingForm } from "~/components/booking/forms/new-booking-form";
import { newBookingHeader } from "~/components/booking/new-booking-header";
import Header from "~/components/layout/header";
import { db } from "~/database/db.server";
import { hasGetAllValue } from "~/hooks/use-model-filters";
import { useRoleAccess } from "~/hooks/use-role-access";
import { useUserData } from "~/hooks/use-user-data";
import { isQuantityTracked } from "~/modules/asset/utils";
import { resolveBookingCustodian } from "~/modules/booking/booking-custodian.server";
import { DRAFT_CREATED_MESSAGE } from "~/modules/booking/constants";
import type { KitSliceSpec } from "~/modules/booking/service.server";
import {
  buildKitSlicesForBooking,
  countArchivedKitMembers,
  createBooking,
  updateBookingNotificationRecipients,
} from "~/modules/booking/service.server";
import { getBookingSettingsForOrganization } from "~/modules/booking-settings/service.server";
import { setSelectedOrganizationIdCookie } from "~/modules/organization/context.server";
import {
  buildTagsSet,
  getTagsForBookingTagsFilter,
} from "~/modules/tag/service.server";
import {
  getTeamMemberForForm,
  getTeamMembersForNotify,
} from "~/modules/team-member/service.server";
import { getWorkingHoursForOrganization } from "~/modules/working-hours/service.server";
import styles from "~/styles/layout/bookings.new.css?url";
import { appendToMetaTitle } from "~/utils/append-to-meta-title";
import { bookingCustodianIsSelf } from "~/utils/bookings";
import { getClientHint } from "~/utils/client-hints";
import { setCookie } from "~/utils/cookies.server";
import { resolveUserFormatPrefsById } from "~/utils/date-format.server";
import { sendNotification } from "~/utils/emitter/send-notification.server";
import { makeShelfError, ShelfError } from "~/utils/error";
import {
  payload,
  error,
  getCurrentSearchParams,
  parseData,
} from "~/utils/http.server";
import { isPersonalOrg } from "~/utils/organization";
import {
  PermissionAction,
  PermissionEntity,
} from "~/utils/permissions/permission.data";
import { requirePermission } from "~/utils/roles.server";

export type NewBookingLoaderReturnType = typeof loader;

export async function loader({ context, request }: LoaderFunctionArgs) {
  const searchParams = getCurrentSearchParams(request);
  const assetIds = searchParams.getAll("assetId");
  const authSession = context.getSession();
  const { userId } = authSession;

  try {
    const { organizationId, currentOrganization, access } =
      await requirePermission({
        userId: authSession?.userId,
        request,
        entity: PermissionEntity.booking,
        action: PermissionAction.create,
      });

    if (isPersonalOrg(currentOrganization)) {
      throw new ShelfError({
        cause: null,
        title: "无法创建预约",
        message:
          "个人空间不能创建预约，请在左上角切换到团队工作空间后再试。",
        label: "Booking",
        status: 403,
        shouldBeCaptured: false,
      });
    }

    const [teamMembersData, tagsData, notifyData] = await Promise.all([
      getTeamMemberForForm({
        organizationId,
        userId,
        access,
        getAll:
          searchParams.has("getAll") &&
          hasGetAllValue(searchParams, "teamMember"),
      }),
      getTagsForBookingTagsFilter({
        organizationId,
      }),
      getTeamMembersForNotify({ organizationId }),
    ]);

    return data(
      payload({
        userId,
        currentOrganization,
        header: newBookingHeader,
        showModal: false,
        ...teamMembersData,
        teamMembersForForm: teamMembersData.teamMembers,
        assetIds: assetIds.length ? assetIds : undefined,
        kitId: undefined as string | undefined,
        ...tagsData,
        ...notifyData,
      }),
      {
        headers: [
          setCookie(await setSelectedOrganizationIdCookie(organizationId)),
        ],
      }
    );
  } catch (cause) {
    const reason = makeShelfError(cause, { userId });
    throw data(error(reason), { status: reason.status });
  }
}

export const meta: MetaFunction<typeof loader> = ({ data }) => [
  { title: data ? appendToMetaTitle(data.header.title) : "" },
];

export type NewBookingActionReturnType = typeof action;

export async function action({ context, request }: ActionFunctionArgs) {
  const authSession = context.getSession();
  const { userId } = authSession;

  try {
    const { organizationId, currentOrganization, access } =
      await requirePermission({
        userId: authSession?.userId,
        request,
        entity: PermissionEntity.booking,
        action: PermissionAction.create,
      });

    if (isPersonalOrg(currentOrganization)) {
      throw new ShelfError({
        cause: null,
        title: "无法创建预约",
        message:
          "个人空间不能创建预约，请在左上角切换到团队工作空间后再试。",
        label: "Booking",
        status: 403,
        shouldBeCaptured: false,
      });
    }

    const formData = await request.formData();
    const intent = formData.get("intent") as string;
    const prefs = await resolveUserFormatPrefsById(
      userId,
      getClientHint(request)
    );
    const workingHours = await getWorkingHoursForOrganization(organizationId);
    const bookingSettings =
      await getBookingSettingsForOrganization(organizationId);

    const payload = parseData(
      formData,
      BookingFormSchema({
        prefs,
        action: "new",
        workingHours,
        bookingSettings,
        bypassTimeLimits: access.policy.bookings.bypassTimeLimits,
      }),
      {
        shouldBeCaptured: false,
        additionalData: { userId, organizationId },
      }
    );

    const {
      name,
      custodian,
      assetIds,
      description,
      tags: commaSeparatedTags,
      startDate: from,
      endDate: to,
    } = payload;

    const custodianFromDb = await resolveBookingCustodian({
      custodianTeamMemberId: custodian.id,
      organizationId,
      userId,
      access,
    });

    if (!from || !to) {
      throw new ShelfError({
        cause: null,
        message: "Booking start and end dates are required.",
        additionalData: { userId, organizationId },
        label: "Booking",
        status: 400,
        shouldBeCaptured: false,
      });
    }

    const tags = buildTagsSet(commaSeparatedTags).set;

    const kitIds = formData.getAll("kitId").map(String).filter(Boolean);

    let kitSlices: KitSliceSpec[] = [];
    let standaloneAssetIds = assetIds?.length ? assetIds : [];
    let archivedMembersLeftOut = 0;

    if (kitIds.length > 0) {
      [kitSlices, archivedMembersLeftOut] = await Promise.all([
        buildKitSlicesForBooking({ kitIds, organizationId }),
        countArchivedKitMembers({ kitIds, organizationId }),
      ]);
      if (kitSlices.length === 0) {
        throw new ShelfError({
          cause: null,
          title: "Kit not found",
          message:
            "The selected kit could not be resolved. Please reload and try again.",
          label: "Booking",
          status: 409,
          shouldBeCaptured: false,
        });
      }
      const kitMemberships = await db.assetKit.findMany({
        where: { kitId: { in: kitIds }, kit: { organizationId } },
        select: { assetId: true },
      });
      const kitMemberIds = new Set(kitMemberships.map((m) => m.assetId));
      standaloneAssetIds = standaloneAssetIds.filter(
        (id) => !kitMemberIds.has(id)
      );
    }

    const booking = await createBooking({
      booking: {
        from,
        to,
        custodianTeamMemberId: custodianFromDb.id,
        name: name!,
        description: description ?? null,
        organizationId,
        creatorId: authSession.userId,
        tags,
      },
      assetIds: standaloneAssetIds,
      kitSlices: kitIds.length > 0 ? kitSlices : undefined,
      hints: getClientHint(request),
    });

    const notificationRecipientIdsRaw = formData.get(
      "notificationRecipientIds"
    ) as string | null;
    if (
      notificationRecipientIdsRaw &&
      access.policy.notifications.manageBookingRecipients
    ) {
      const recipientIds = notificationRecipientIdsRaw
        .split(",")
        .filter(Boolean);
      if (recipientIds.length > 0) {
        await updateBookingNotificationRecipients({
          bookingId: booking.id,
          organizationId,
          teamMemberIds: recipientIds,
        });
      }
    }

    sendNotification({
      title: "草稿已创建",
      message: `${DRAFT_CREATED_MESSAGE}${
        archivedMembersLeftOut > 0
          ? ` ${archivedAssetsLeftOut(archivedMembersLeftOut)}`
          : ""
      }`,
      icon: { name: "success", variant: "success" },
      senderId: authSession.userId,
    });

    const bookingHasAssets =
      standaloneAssetIds.length > 0 || kitSlices.length > 0;

    if (intent === "scan") {
      return redirect(`/bookings/${booking.id}/overview/scan-assets`);
    }

    if (bookingHasAssets) {
      let redirectUrl = `/bookings/${booking.id}/overview`;
      if (standaloneAssetIds.length === 1) {
        const [singleAssetId] = standaloneAssetIds;
        const addedAsset = await db.asset.findFirst({
          where: { id: singleAssetId, organizationId, archivedAt: null },
          select: { id: true, type: true },
        });
        if (addedAsset && isQuantityTracked(addedAsset)) {
          redirectUrl += `?adjustQty=${singleAssetId}`;
        }
      }
      return redirect(redirectUrl);
    } else {
      const manageAssetsUrl = `/bookings/${
        booking.id
      }/overview/manage-assets?${new URLSearchParams({
        bookingFrom: (booking.from as Date).toISOString(),
        bookingTo: (booking.to as Date).toISOString(),
        hideUnavailable: "true",
        unhideAssetsBookigIds: booking.id,
      })}`;

      return redirect(manageAssetsUrl);
    }
  } catch (cause) {
    const reason = makeShelfError(cause, { userId });
    return data(error(reason), { status: reason.status });
  }
}

export const links: LinksFunction = () => [{ rel: "stylesheet", href: styles }];

export const handle = {
  name: "bookings.new",
};

export default function NewBooking() {
  const { header, teamMembers, assetIds, kitId, showModal } =
    useLoaderData<typeof loader>();
  const user = useUserData();
  const roleAccess = useRoleAccess();
  const dynamicTitle = useAtomValue(dynamicTitleAtom);

  const custodianRef = bookingCustodianIsSelf(roleAccess)
    ? teamMembers.find((tm) => tm.userId === user!.id)?.id
    : undefined;

  const pageTitle = dynamicTitle?.trim().length
    ? dynamicTitle
    : header?.title ?? newBookingHeader.title;

  return (
    <div className="relative">
      <Header
        title={pageTitle}
        subHeading={header?.subHeading}
        hideBreadcrumbs={showModal}
        classNames={showModal ? "[&>div]:border-b-0" : undefined}
      />
      <div className="booking-route-form-wrapper">
        <NewBookingForm
          booking={{
            assetIds,
            custodianRef,
            kitId,
          }}
        />
      </div>
    </div>
  );
}
