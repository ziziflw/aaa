import {
  AssetStatus,
  AssetType,
  BookingStatus,
  TagUseFor,
  type Prisma,
} from "@prisma/client";
import { DateTime } from "luxon";
import { Outlet, useMatches, data, redirect } from "react-router";
import type {
  ActionFunctionArgs,
  LinksFunction,
  LoaderFunctionArgs,
  MetaFunction,
} from "react-router";
import { z } from "zod";
import { ApproveBookingSchema } from "~/components/booking/approval/approve-booking-dialog";
import { BulkRemoveAssetsAndKitSchema } from "~/components/booking/bulk-remove-asset-and-kit-dialog";
import { CheckinIntentEnum } from "~/components/booking/checkin-dialog";
import { CheckoutIntentEnum } from "~/components/booking/checkout-dialog";
import {
  BookingFormSchema,
  CancelBookingSchema,
  ExtendBookingSchema,
} from "~/components/booking/forms/forms-schema";
import { BookingPageContent } from "~/components/booking/page-content";
import { RevertToDraftSchema } from "~/components/booking/revert-to-draft-dialog";
import { ErrorContent } from "~/components/errors";
import ContextualModal from "~/components/layout/contextual-modal";
import ContextualSidebar from "~/components/layout/contextual-sidebar";
import type { HeaderData } from "~/components/layout/header/types";

import { db } from "~/database/db.server";
import { hasGetAllValue } from "~/hooks/use-model-filters";
import { LOCATION_WITH_HIERARCHY } from "~/modules/asset/fields";
import { ASSET_MODEL_IMAGE_SELECT } from "~/modules/asset/image-select";
import { getPrimaryLocation } from "~/modules/asset/utils";
import { resolveBookingCustodian } from "~/modules/booking/booking-custodian.server";
import { buildAvailableUnitsByAsset } from "~/modules/booking/booking-overview-availability.server";
import {
  primeBookingOverviewCache,
  readBookingOverviewCache,
} from "~/modules/booking/booking-overview-client-cache";
import {
  BOOKING_DISPOSITION_CATEGORIES,
  computeBookingSliceUnitCounts,
} from "~/modules/booking/booking-slice-unit-counts.server";
import {
  isManualSourceSlice,
  parseSourceLocationsFromFormData,
} from "~/modules/booking/checkout-source-location";
import {
  assertNoCheckoutSourceQuestions,
  getCheckoutSourceQuestions,
  loadMultiPlacedPoolIds,
  loadSliceSourceLocations,
} from "~/modules/booking/checkout-source-location.server";
import { sendBookingUpdatedEmail } from "~/modules/booking/email-helpers";
import { isExtendableStatus } from "~/modules/booking/extend-eligibility";
import {
  loadNextReservations,
  NO_NEXT_RESERVATIONS,
} from "~/modules/booking/next-reservations.server";
import { readBookingRequestVersion } from "~/modules/booking/request-version.server";
import {
  assertBookingDeleteConfirmed,
  archiveBooking,
  cancelBooking,
  checkinAssets,
  checkinBooking,
  checkoutAssets,
  checkoutBooking,
  checkoutRemainingAssets,
  deleteBooking,
  extendBooking,
  getBooking,
  getBookingFlags,
  getDetailedPartialCheckinData,
  getDetailedPartialCheckoutData,
  removeAssets,
  reserveBooking,
  approveBooking,
  revertBookingToDraft,
  updateBasicBooking,
  updateBookingNotificationRecipients,
} from "~/modules/booking/service.server";
import { shapeBookingAssets } from "~/modules/booking/shape-booking-assets";
import {
  buildArchivedAssets,
  buildUnavailableAssets,
} from "~/modules/booking/unavailable-assets";
import {
  calculateBookingLifecycleProgress,
  calculatePartialCheckinProgress,
  calculateUnitCheckinProgress,
  stillOutOnOverdueKitSlice,
} from "~/modules/booking/utils.server";
import { findModelRequestShortfallsForBooking } from "~/modules/booking-model-request/service.server";
import {
  assertQuickCheckinAllowed,
  assertQuickCheckoutAllowed,
} from "~/modules/booking-settings/explicit-checkout";
import { getBookingSettingsForOrganization } from "~/modules/booking-settings/service.server";
import { createNotes } from "~/modules/note/service.server";
import { setSelectedOrganizationIdCookie } from "~/modules/organization/context.server";
import { TAG_WITH_COLOR_SELECT } from "~/modules/tag/constants";
import { buildTagsSet } from "~/modules/tag/service.server";
import {
  getTeamMemberForCustodianFilter,
  getTeamMemberForForm,
  getTeamMembersForNotify,
} from "~/modules/team-member/service.server";
import type { RouteHandleWithName } from "~/modules/types";
import { USER_NAME_SELECT } from "~/modules/user/fields";
import { getUserByID } from "~/modules/user/service.server";
import { getWorkingHoursForOrganization } from "~/modules/working-hours/service.server";
import bookingPageCss from "~/styles/booking.css?url";
import { appendToMetaTitle } from "~/utils/append-to-meta-title";
import {
  assertCanDeleteBooking,
  canSeeBooking,
  validateBookingOwnership,
} from "~/utils/booking-authorization.server";
import { canAssignModelUnits } from "~/utils/booking-model-requests";
import { calculateTotalValueOfAssets } from "~/utils/bookings";
import { checkExhaustiveSwitch } from "~/utils/check-exhaustive-switch";
import { getClientHint } from "~/utils/client-hints";
import { DATE_TIME_FORMAT } from "~/utils/constants";
import {
  setCookie,
  updateCookieWithPerPage,
  userPrefs,
} from "~/utils/cookies.server";
import { resolveUserFormatPrefsById } from "~/utils/date-format.server";
import { DeleteConfirmationSchema } from "~/utils/delete-confirmation";
import { sendNotification } from "~/utils/emitter/send-notification.server";
import {
  ShelfError,
  VALIDATION_ERROR,
  badRequest,
  isZodValidationError,
  makeShelfError,
} from "~/utils/error";
import {
  payload,
  error,
  getCurrentSearchParams,
  getParams,
  parseData,
} from "~/utils/http.server";
import { getParamsValues } from "~/utils/list";
import { logMissingFormIntent } from "~/utils/logger";
import { wrapLinkForNote, wrapUserLinkForNote } from "~/utils/markdoc-wrappers";
import {
  PermissionAction,
  PermissionEntity,
} from "~/utils/permissions/permission.data";
import { hasPermission } from "~/utils/permissions/permission.validator.server";
import { canRemoveBookingItems } from "~/utils/permissions/role-access";
import { requirePermission } from "~/utils/roles.server";
import type { Route } from "./+types/bookings.$bookingId.overview";

export type BookingPageLoaderData = typeof loader;

export async function loader({ context, request, params }: LoaderFunctionArgs) {
  const authSession = context.getSession();
  const { userId } = authSession;
  const { bookingId } = getParams(params, z.object({ bookingId: z.string() }), {
    additionalData: { userId },
  });

  const searchParams = getCurrentSearchParams(request);
  const paramsValues = getParamsValues(searchParams);
  const { page, perPageParam, orderDirection, search } = paramsValues;
  const orderBy =
    paramsValues.orderBy === "createdAt" ? "status" : paramsValues.orderBy;

  const cookie = await updateCookieWithPerPage(request, perPageParam);
  const { perPage } = cookie;

  try {
    const { organizationId, currentOrganization, userOrganizations, access } =
      await requirePermission({
        userId: authSession?.userId,
        request,
        entity: PermissionEntity.booking,
        action: PermissionAction.read,
      });

    const reviewableVersion =
      authSession?.userId &&
      (await hasPermission({
        userId: authSession.userId,
        organizationId,
        roles: userOrganizations.find(
          (o) => o.organization.id === organizationId
        )?.roles,
        workspace: access.workspaceGrants,
        entity: PermissionEntity.booking,
        action: PermissionAction.approve,
      }))
        ? await readBookingRequestVersion(db, {
            bookingId,
            organizationId,
            pendingOnly: true,
          })
        : null;

    const [booking, tags, notifyData] = await Promise.all([
      getBooking({
        id: bookingId,
        organizationId: organizationId,
        userOrganizations,
        request,
        extraInclude: {
          creator: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              displayName: true,
              profilePicture: true,
            },
          },
          ...(access.policy.notifications.manageBookingRecipients
            ? {
                notificationRecipients: {
                  select: {
                    id: true,
                    name: true,
                    user: {
                      select: {
                        id: true,
                        email: true,
                        ...USER_NAME_SELECT,
                      },
                    },
                  },
                },
              }
            : {}),
        },
      }),
      db.tag.findMany({
        where: {
          organizationId,
          OR: [
            { useFor: { isEmpty: true } },
            { useFor: { has: TagUseFor.BOOKING } },
          ],
        },
        orderBy: { name: "asc" },
      }),
      access.policy.notifications.manageBookingRecipients
        ? getTeamMembersForNotify({ organizationId })
        : Promise.resolve({
            teamMembersForNotify: [],
            totalTeamMembersForNotify: 0,
          }),
    ]);

    if (booking.custodianTeamMemberId) {
      notifyData.teamMembersForNotify = notifyData.teamMembersForNotify.filter(
        (tm) => tm.id !== booking.custodianTeamMemberId
      );
      notifyData.totalTeamMembersForNotify =
        notifyData.teamMembersForNotify.length;
    }

    if (
      !canSeeBooking({
        access,
        booking,
        userId: authSession.userId,
      })
    ) {
      throw new ShelfError({
        cause: null,
        message: "You are not authorized to view this booking",
        status: 403,
        label: "Booking",
        shouldBeCaptured: false,
      });
    }

    const bookingAssets = booking.bookingAssets.map((ba) => {
      const sourceKit = ba.assetKitId
        ? ba.asset.assetKits.find((ak) => ak.id === ba.assetKitId) ?? null
        : null;
      return {
        ...ba.asset,
        bookingAssetId: ba.id,
        bookedQuantity: ba.quantity,
        kitId: sourceKit?.kitId ?? null,
        kit: sourceKit?.kit ?? null,
      };
    });

    const hasAvailableAssets = bookingAssets.some(
      (asset) => asset.status === "AVAILABLE"
    );
    const canHavePartialCheckins = ["ONGOING", "OVERDUE"].includes(
      booking.status
    );

    const { checkedInAssetIds, partialCheckinDetails } =
      hasAvailableAssets || canHavePartialCheckins
        ? await getDetailedPartialCheckinData(booking.id)
        : { checkedInAssetIds: [] as string[], partialCheckinDetails: {} };

    const hasCheckedOutAssets = booking.bookingAssets.some(
      (ba) => ba.asset.status === "CHECKED_OUT"
    );
    const canHavePartialCheckouts = [
      "RESERVED",
      "ONGOING",
      "OVERDUE",
      "COMPLETE",
      "ARCHIVED",
    ].includes(booking.status);
    const { checkedOutAssetIds, partialCheckoutDetails } =
      hasCheckedOutAssets || canHavePartialCheckouts
        ? await getDetailedPartialCheckoutData({
            bookingId: booking.id,
            organizationId,
          })
        : { checkedOutAssetIds: [] as string[], partialCheckoutDetails: {} };

    const allBookingAssetIds = [
      ...new Set(booking.bookingAssets.map((ba) => ba.assetId)),
    ];
    const allBookingKitIds = [
      ...new Set(
        booking.bookingAssets
          .flatMap((ba) => {
            const liveKitId = ba.assetKitId
              ? ba.asset.assetKits.find((ak) => ak.id === ba.assetKitId)
                  ?.kitId ?? null
              : null;
            return [liveKitId, ba.sourceKitId];
          })
          .filter((id): id is string => id !== null)
      ),
    ];

    const qtyAssetIdsInBooking = booking.bookingAssets
      .filter((ba) => ba.asset?.type === "QUANTITY_TRACKED")
      .map((ba) => ba.assetId);

    const [
      teamMembersData,
      teamMembersForFormData,
      rawAssets,
      bookingFlags,
      rawKits,
      modelShortfalls,
      nextReservations,
    ] = await Promise.all([
      getTeamMemberForCustodianFilter({
        organizationId,
        getAll:
          searchParams.has("getAll") &&
          hasGetAllValue(searchParams, "teamMember"),
        trustedSelectedTeamMembers: booking.custodianTeamMemberId
          ? [booking.custodianTeamMemberId]
          : [],
        filterByUserId: !access.custody.seeAll,
        userId,
      }),

      getTeamMemberForForm({
        organizationId,
        userId,
        access,
        custodianUserId: booking.custodianUserId || undefined,
        custodianTeamMemberId: booking.custodianTeamMemberId || undefined,
        bookingStatus: booking.status,
        getAll:
          searchParams.has("getAll") &&
          hasGetAllValue(searchParams, "teamMember"),
      }),

      db.asset.findMany({
        where: {
          id: { in: allBookingAssetIds },
          organizationId,
        },
        include: {
          category: true,
          custody: { select: { id: true, quantity: true, kitCustodyId: true } },
          tags: TAG_WITH_COLOR_SELECT,
          assetKits: {
            include: {
              kit: { include: { location: LOCATION_WITH_HIERARCHY } },
            },
          },
          assetLocations: {
            include: { location: LOCATION_WITH_HIERARCHY },
          },
          qrCodes: { take: 1, select: { id: true } },
          barcodes: { select: { id: true, type: true, value: true } },
          ...ASSET_MODEL_IMAGE_SELECT,
          bookingAssets: {
            where: {
              OR: [
                {
                  booking: {
                    ...(booking.from && booking.to
                      ? {
                          OR: [
                            {
                              status: "RESERVED",
                              id: { not: booking.id },
                              OR: [
                                {
                                  from: { lte: booking.to },
                                  to: { gte: booking.from },
                                },
                                {
                                  from: { gte: booking.from },
                                  to: { lte: booking.to },
                                },
                              ],
                            },
                            {
                              status: { in: ["ONGOING", "OVERDUE"] },
                              id: { not: booking.id },
                              OR: [
                                {
                                  from: { lte: booking.to },
                                  to: { gte: booking.from },
                                },
                                {
                                  from: { gte: booking.from },
                                  to: { lte: booking.to },
                                },
                              ],
                            },
                          ],
                        }
                      : {}),
                  },
                },
                stillOutOnOverdueKitSlice({ currentBookingId: booking.id }),
              ],
            },
            include: {
              booking: true,
            },
          },
        },
      }),

      getBookingFlags({
        id: booking.id,
        assetIds: bookingAssets.map((a) => a.id),
        modelRequestCount: booking.modelRequests?.length ?? 0,
        from: booking.from,
        to: booking.to,
        organizationId,
      }),

      db.kit.findMany({
        where: {
          id: { in: allBookingKitIds },
          organizationId,
        },
        include: {
          category: {
            select: {
              id: true,
              name: true,
              color: true,
            },
          },
          qrCodes: { take: 1, select: { id: true } },
          barcodes: { select: { id: true, type: true, value: true } },
          location: LOCATION_WITH_HIERARCHY,
          _count: { select: { assetKits: true } },
        },
      }),

      canAssignModelUnits(booking.status)
        ? findModelRequestShortfallsForBooking({
            booking: {
              id: booking.id,
              from: booking.from,
              to: booking.to,
              modelRequests: booking.modelRequests ?? [],
            },
            organizationId,
          })
        : [],

      isExtendableStatus(booking.status)
        ? loadNextReservations({
            organizationId,
            bookingId: booking.id,
            viewer: { userId, seesAllBookings: access.bookings.seeAll },
          })
        : NO_NEXT_RESERVATIONS,
    ]);

    const assetDetailsMap = new Map(rawAssets.map((a) => [a.id, a]));

    const kitsById = new Map(rawKits.map((kit) => [kit.id, kit]));

    const modelNameByRequestId = new Map<string, string>(
      (booking.modelRequests ?? []).map((request) => [
        request.id,
        request.assetModel.name,
      ])
    );

    const poolSliceAssetIds = booking.bookingAssets
      .filter(
        (ba) =>
          ba.asset.type === AssetType.QUANTITY_TRACKED &&
          isManualSourceSlice(ba)
      )
      .map((ba) => ba.assetId);
    const [sourceLocationsById, multiPlacedPoolIds] = await Promise.all([
      loadSliceSourceLocations({
        organizationId,
        locationIds: booking.bookingAssets.map((ba) => ba.sourceLocationId),
      }),
      loadMultiPlacedPoolIds({ organizationId, assetIds: poolSliceAssetIds }),
    ]);

    const enrichedAssetsForView = booking.bookingAssets.map((ba) => {
      const detail = assetDetailsMap.get(ba.assetId);
      const base = detail ?? ba.asset;
      const matchedAssetKit = ba.assetKitId
        ? (detail ?? ba.asset).assetKits.find(
            (ak) => ak.id === ba.assetKitId
          ) ?? null
        : null;

      const rawSnapshotKit =
        !matchedAssetKit && ba.sourceKitId
          ? kitsById.get(ba.sourceKitId) ?? null
          : null;
      const snapshotKit = rawSnapshotKit
        ? {
            id: rawSnapshotKit.id,
            name: rawSnapshotKit.name,
            image: rawSnapshotKit.image,
            location: rawSnapshotKit.location
              ? {
                  id: rawSnapshotKit.location.id,
                  name: rawSnapshotKit.location.name,
                }
              : null,
            category: rawSnapshotKit.category
              ? { name: rawSnapshotKit.category.name }
              : null,
          }
        : null;

      const isRemovedFromKit =
        Boolean(snapshotKit) &&
        !ba.asset.assetKits.some((ak) => ak.kitId === ba.sourceKitId);

      return {
        ...base,
        kitId: matchedAssetKit?.kitId ?? snapshotKit?.id ?? null,
        kit: matchedAssetKit?.kit ?? snapshotKit,
        location: getPrimaryLocation(base) ?? null,
        bookingAssetId: ba.id,
        bookedQuantity: ba.quantity ?? 1,
        isRemovedFromKit,
        isKitDriven: ba.assetKitId != null,
        fulfilsModelName: ba.bookingModelRequestId
          ? modelNameByRequestId.get(ba.bookingModelRequestId) ?? null
          : null,
        sourceLocation:
          isManualSourceSlice(ba) && multiPlacedPoolIds.has(ba.assetId)
            ? sourceLocationsById.get(ba.sourceLocationId) ?? null
            : null,
      };
    });

    const dispositionLogs =
      qtyAssetIdsInBooking.length > 0
        ? await db.consumptionLog.findMany({
            where: {
              bookingId: booking.id,
              assetId: { in: qtyAssetIdsInBooking },
              category: { in: [...BOOKING_DISPOSITION_CATEGORIES] },
            },
            select: {
              assetId: true,
              category: true,
              quantity: true,
              bookingAssetId: true,
            },
          })
        : [];

    type DispositionBreakdown = {
      returned: number;
      consumed: number;
      lost: number;
      damaged: number;
    };
    const emptyBreakdown = (): DispositionBreakdown => ({
      returned: 0,
      consumed: 0,
      lost: 0,
      damaged: 0,
    });

    const bookingAssetRowsByAsset = new Map<
      string,
      Array<{
        id: string;
        quantity: number;
        assetKitId: string | null;
      }>
    >();
    const assetStatusByAsset = new Map<string, AssetStatus>();
    for (const ba of booking.bookingAssets) {
      if (ba.asset?.type !== "QUANTITY_TRACKED") continue;
      const arr = bookingAssetRowsByAsset.get(ba.assetId) ?? [];
      arr.push({
        id: ba.id,
        quantity: ba.quantity,
        assetKitId: ba.assetKitId ?? null,
      });
      bookingAssetRowsByAsset.set(ba.assetId, arr);
      assetStatusByAsset.set(ba.assetId, ba.asset.status);
    }

    const checkoutSessions =
      qtyAssetIdsInBooking.length > 0
        ? await db.partialBookingCheckout.findMany({
            where: { bookingId: booking.id },
            select: {
              assetIds: true,
              quantities: true,
              bookingAssetIds: true,
            },
          })
        : [];

    const {
      checkedOutByBookingAsset,
      dispositionedByBookingAsset,
      breakdownByBookingAsset,
    } = computeBookingSliceUnitCounts({
      bookingAssetRowsByAsset,
      dispositionLogs,
      checkoutSessions,
    });

    const enrichedAssetsForSort = enrichedAssetsForView.map((asset) => {
      const bookingAssetId = (asset as { bookingAssetId?: string })
        .bookingAssetId;
      return {
        ...asset,
        checkedOutQuantity: bookingAssetId
          ? checkedOutByBookingAsset.get(bookingAssetId) ?? 0
          : 0,
        dispositionedQuantity: bookingAssetId
          ? dispositionedByBookingAsset.get(bookingAssetId) ?? 0
          : 0,
        dispositionBreakdown:
          (bookingAssetId && breakdownByBookingAsset.get(bookingAssetId)) ||
          emptyBreakdown(),
      };
    });

    const view = shapeBookingAssets({
      rawAssets: enrichedAssetsForSort,
      rawKits,
      search,
      orderBy,
      orderDirection,
      page,
      perPage,
      partialCheckinDetails,
      bookingStatus: booking.status,
    });

    const isActiveBooking =
      booking.status === BookingStatus.ONGOING ||
      booking.status === BookingStatus.OVERDUE;

    const remainingToCheckOutByAsset: Record<string, number> = {};
    for (const [assetId, rows] of bookingAssetRowsByAsset) {
      const totalBooked = rows.reduce((sum, row) => sum + row.quantity, 0);
      let totalCheckedOut = 0;
      for (const row of rows) {
        totalCheckedOut += checkedOutByBookingAsset.get(row.id) ?? 0;
      }
      if (
        isActiveBooking &&
        totalBooked > 0 &&
        totalCheckedOut === 0 &&
        assetStatusByAsset.get(assetId) === AssetStatus.CHECKED_OUT
      ) {
        remainingToCheckOutByAsset[assetId] = 0;
        continue;
      }
      remainingToCheckOutByAsset[assetId] = Math.max(
        0,
        totalBooked - totalCheckedOut
      );
    }

    const availableUnitsByAsset = await buildAvailableUnitsByAsset({
      rawAssets,
      qtyAssetIdsInBooking,
      organizationId,
      booking,
    });

    const enrichedItems = view.items.map((item) => ({
      ...item,
      assets: item.assets.map((asset) => {
        const bookingAssetId = (asset as { bookingAssetId?: string })
          .bookingAssetId;
        return {
          ...asset,
          dispositionedQuantity: bookingAssetId
            ? dispositionedByBookingAsset.get(bookingAssetId) ?? 0
            : 0,
          dispositionBreakdown:
            (bookingAssetId && breakdownByBookingAsset.get(bookingAssetId)) ||
            emptyBreakdown(),
          checkedOutQuantity: bookingAssetId
            ? checkedOutByBookingAsset.get(bookingAssetId) ?? 0
            : 0,
        };
      }),
    }));

    const assetCategories = booking.bookingAssets
      .map((ba) => ba.asset.category)
      .filter((category) => category !== null && category !== undefined)
      .filter(
        (category, index, self) =>
          index === self.findIndex((c) => c.id === category.id)
      );
    const kitCategories = rawKits
      .map((kit) => kit.category)
      .filter((category) => category !== null && category !== undefined)
      .filter(
        (category, index, self) =>
          index === self.findIndex((c) => c.id === category.id)
      );

    const allCategories = [...assetCategories, ...kitCategories];

    const bookingAssetsForProgress = enrichedAssetsForView.map((asset) => ({
      id: asset.id,
      kitId: asset.kitId,
    }));
    const totalBookingAssets = bookingAssetsForProgress.length;

    const bookingSettings = await db.bookingSettings.findUnique({
      where: { organizationId },
      select: { countKitsAsSingleUnit: true },
    });
    const countKitsAsSingleUnit =
      bookingSettings?.countKitsAsSingleUnit ?? false;

    const partialCheckinProgress = countKitsAsSingleUnit
      ? calculateUnitCheckinProgress(
          bookingAssetsForProgress,
          checkedInAssetIds,
          booking.status
        )
      : calculatePartialCheckinProgress(
          totalBookingAssets,
          checkedInAssetIds,
          booking.status
        );

    const sliceMarkersByBookingAssetId = new Map(
      booking.bookingAssets.map((ba) => [
        ba.id,
        { out: Boolean(ba.checkedOutAt), in: Boolean(ba.checkedInAt) },
      ])
    );
    const sliceCheckedOutAssetIds = [
      ...new Set(
        booking.bookingAssets
          .filter((ba) => ba.checkedOutAt)
          .map((ba) => ba.assetId)
      ),
    ];
    const bookingHasSliceMarkers = sliceCheckedOutAssetIds.length > 0;
    const lifecycleProgress = calculateBookingLifecycleProgress({
      bookingAssets: enrichedAssetsForView.map((a) => {
        const isQty = a.type === "QUANTITY_TRACKED";
        const marker = sliceMarkersByBookingAssetId.get(a.bookingAssetId);
        const rowCheckedOutUnits = isQty
          ? checkedOutByBookingAsset.get(a.bookingAssetId) ?? 0
          : 0;
        return {
          id: a.id,
          kitId: a.kitId,
          status: a.status,
          assetType: a.type,
          bookedQuantity: a.bookedQuantity,
          checkedOutQuantity: rowCheckedOutUnits,
          dispositionedQuantity: isQty
            ? dispositionedByBookingAsset.get(a.bookingAssetId) ?? 0
            : 0,
          sliceCheckedOut: bookingHasSliceMarkers
            ? marker?.out ?? false
            : undefined,
          sliceCheckedIn: bookingHasSliceMarkers
            ? marker?.in ?? false
            : undefined,
          dispatchedQuantity:
            isQty && bookingHasSliceMarkers
              ? rowCheckedOutUnits > 0
                ? Math.min(rowCheckedOutUnits, a.bookedQuantity ?? 0)
                : marker?.out
                ? a.bookedQuantity ?? 0
                : 0
              : undefined,
        };
      }),
      checkedInAssetIds,
      checkedOutAssetIds: sliceCheckedOutAssetIds,
      bookingStatus: booking.status,
      archivedWithoutCheckin: booking.archivedWithoutCheckin,
      countKitsAsSingleUnit,
    });

    const modelName = {
      singular: "项目",
      plural: "项目",
    };

    const header: HeaderData = {
      title: `Edit | ${booking.name}`,
    };

    const teamMembersForForm = teamMembersForFormData.teamMembers;

    const checkoutSourceQuestions = (
      [
        BookingStatus.RESERVED,
        BookingStatus.ONGOING,
        BookingStatus.OVERDUE,
      ] as BookingStatus[]
    ).includes(booking.status)
      ? await getCheckoutSourceQuestions({
          organizationId,
          bookingId: booking.id,
        })
      : [];

    const requestVersion =
      booking.status === BookingStatus.RESERVED && booking.approvedAt === null
        ? reviewableVersion
        : null;

    return data(
      payload({
        userId,
        currentOrganization,
        header,
        booking,
        requestVersion,
        modelShortfalls,
        modelName,
        hasDispositionedUnits: dispositionLogs.length > 0,
        nextReservations,
        items: enrichedItems,
        page,
        totalItems: view.totalPaginationItems,
        totalPaginationItems: view.totalPaginationItems,
        perPage,
        totalPages: view.totalPages,
        ...teamMembersData,
        teamMembersForForm,
        bookingFlags,
        unavailableAssets: buildUnavailableAssets(bookingAssets),
        archivedAssets: buildArchivedAssets(bookingAssets),
        totalKits: view.totalKits,
        totalValue: calculateTotalValueOfAssets({
          assets: bookingAssets.map((a) => ({
            valuation: a.valuation,
            bookedQuantity: a.bookedQuantity,
          })),
          currency: currentOrganization.currency,
          locale: getClientHint(request).locale,
        }),
        assetsCount: view.assetsCount,
        totalAssets: totalBookingAssets,
        allCategories,
        tags,
        totalTags: tags.length,
        partialCheckinProgress,
        partialCheckinDetails,
        lifecycleProgress,
        checkedOutAssetIds,
        remainingToCheckOutByAsset,
        checkoutSourceQuestions,
        availableUnitsByAsset,
        partialCheckoutDetails,
        rawAssets: enrichedAssetsForSort,
        rawKits,
        search,
        searchFieldLabel: "搜索设备与套件",
        searchFieldTooltip: {
          title: "搜索预约内容",
          text: "搜索此预约中的设备和套件。多个关键词用逗号（,）分隔表示“或”关系。支持以下字段：\n- 名称\n- 设备 ID（SAM-id，仅设备）\n- 分类\n- 标签（仅设备）\n- 位置\n- 二维码值\n- 条码值",
        },
        ...notifyData,
      }),
      {
        headers: [setCookie(await userPrefs.serialize(cookie))],
      }
    );
  } catch (cause) {
    const reason = makeShelfError(cause, { userId, bookingId });
    throw data(error(reason), { status: reason.status });
  }
}

export async function clientLoader({
  request,
  params,
  serverLoader,
}: Route.ClientLoaderArgs) {
  const bookingId = params.bookingId as string;
  const url = new URL(request.url);

  const cached = readBookingOverviewCache(bookingId, url);
  if (cached.hit) {
    const serverData = cached.data as Awaited<ReturnType<typeof serverLoader>>;
    const paramsValues = getParamsValues(url.searchParams);
    const orderBy =
      paramsValues.orderBy === "createdAt" ? "status" : paramsValues.orderBy;
    const view = shapeBookingAssets({
      rawAssets: serverData.rawAssets,
      rawKits: serverData.rawKits,
      search: paramsValues.search,
      orderBy,
      orderDirection: paramsValues.orderDirection,
      page: paramsValues.page,
      perPage: serverData.perPage,
      partialCheckinDetails: serverData.partialCheckinDetails,
      bookingStatus: serverData.booking.status,
    });
    return {
      ...serverData,
      items: view.items,
      page: paramsValues.page,
      search: paramsValues.search,
      totalItems: view.totalPaginationItems,
      totalPaginationItems: view.totalPaginationItems,
      totalPages: view.totalPages,
      totalKits: view.totalKits,
      assetsCount: view.assetsCount,
    };
  }

  const serverData = await serverLoader();
  primeBookingOverviewCache(bookingId, url, serverData);
  return serverData;
}
clientLoader.hydrate = true as const;

export const meta: MetaFunction<typeof loader> = ({ data }) => [
  { title: data ? appendToMetaTitle(data.header.title) : "" },
];

export const links: LinksFunction = () => [
  {
    rel: "stylesheet",
    href: bookingPageCss,
  },
];

export const handle = {
  breadcrumb: () => "single",
  name: "bookings.$bookingId.overview",
};

export type BookingPageActionData = typeof action;

const INTENT_VERB = {
  save: "save",
  reserve: "reserve",
  delete: "delete",
  removeAsset: "remove items from",
  checkOut: "check out",
  checkOutRemaining: "check out",
  checkIn: "check in",
  archive: "archive",
  "discard-draft": "discard",
  cancel: "cancel",
  removeKit: "remove kits from",
  "revert-to-draft": "revert",
  "approve-booking": "approve",
  "extend-booking": "change the end date of",
  "bulk-remove-asset-or-kit": "remove items from",
  "partial-checkin": "check in",
  "partial-checkout": "check out",
  updateNotificationRecipients: "change the notification recipients of",
} as const;

export async function action({ context, request, params }: ActionFunctionArgs) {
  const authSession = context.getSession();
  const { userId } = authSession;
  const { bookingId: id } = getParams(
    params,
    z.object({ bookingId: z.string() }),
    {
      additionalData: { userId },
    }
  );

  try {
    const formData = await request.formData();
    logMissingFormIntent({ formData, request, bookingId: id, userId });
    const {
      intent,
      checkoutIntentChoice,
      expiredCheckoutNewTo,
      checkinIntentChoice,
      origin,
    } = parseData(
      formData,
      z.object({
        intent: z.enum([
          "save",
          "reserve",
          "delete",
          "removeAsset",
          "checkOut",
          "checkOutRemaining",
          "checkIn",
          "archive",
          "discard-draft",
          "cancel",
          "removeKit",
          "revert-to-draft",
          "approve-booking",
          "extend-booking",
          "bulk-remove-asset-or-kit",
          "partial-checkin",
          "partial-checkout",
          "updateNotificationRecipients",
        ]),
        nameChangeOnly: z
          .string()
          .optional()
          .transform((val) => (val === "yes" ? true : false)),
        checkoutIntentChoice: z.nativeEnum(CheckoutIntentEnum).optional(),
        expiredCheckoutNewTo: z.string().optional(),
        checkinIntentChoice: z.nativeEnum(CheckinIntentEnum).optional(),
        origin: z.enum(["bookings-list"]).optional(),
      }),
      {
        additionalData: { userId },
      }
    );

    const intent2ActionMap: { [K in typeof intent]: PermissionAction } = {
      delete: PermissionAction.delete,
      reserve: PermissionAction.create,
      save: PermissionAction.update,
      removeAsset: PermissionAction.update,
      checkOut: PermissionAction.checkout,
      checkOutRemaining: PermissionAction.checkout,
      checkIn: PermissionAction.checkin,
      archive: PermissionAction.archive,
      "discard-draft": PermissionAction.archive,
      cancel: PermissionAction.cancel,
      removeKit: PermissionAction.update,
      "revert-to-draft": PermissionAction.update,
      "approve-booking": PermissionAction.approve,
      "extend-booking": PermissionAction.extend,
      "bulk-remove-asset-or-kit": PermissionAction.update,
      "partial-checkin": PermissionAction.checkin,
      "partial-checkout": PermissionAction.checkout,
      updateNotificationRecipients: PermissionAction.update,
    };

    const { organizationId, access, userOrganizations } =
      await requirePermission({
        userId,
        request,
        entity: PermissionEntity.booking,
        action: intent2ActionMap[intent],
      });

    const user = await getUserByID(userId, {
      select: {
        id: true,
        firstName: true,
        lastName: true,
        displayName: true,
      } satisfies Prisma.UserSelect,
    });

    const headers = [
      setCookie(await setSelectedOrganizationIdCookie(organizationId)),
    ];

    if (intent === "delete") {
      if (!access.bookings.writeAll) {
        const b = await getBooking({ id, organizationId, request });
        assertCanDeleteBooking({ access, booking: b, userId });
      }

      const { confirmation } = parseData(formData, DeleteConfirmationSchema);
      await assertBookingDeleteConfirmed({ id, organizationId, confirmation });

      const deletedBooking = await deleteBooking(
        { id, organizationId },
        getClientHint(request),
        userId
      );

      const actor = wrapUserLinkForNote({ ...user, id: userId });
      const deletedBookingLink = wrapLinkForNote(
        `/bookings/${deletedBooking.id}`,
        deletedBooking.name.trim()
      );
      await createNotes({
        content: `${actor} deleted booking ${deletedBookingLink}.`,
        type: "UPDATE",
        userId: userId,
        assetIds: [
          ...new Set(
            deletedBooking.bookingAssets.map(
              (ba: { asset: { id: string } }) => ba.asset.id
            )
          ),
        ],
        organizationId,
      });

      sendNotification({
        title: "预约已删除",
        message: "预约已成功删除。",
        icon: { name: "trash", variant: "error" },
        senderId: userId,
      });

      return redirect("/bookings", {
        headers,
      });
    }

    const [basicBookingInfo, workingHours, bookingSettings] = await Promise.all(
      [
        db.booking.findFirstOrThrow({
          where: { id, organizationId },
          select: {
            id: true,
            status: true,
            from: true,
            to: true,
            creatorId: true,
            custodianUserId: true,
            custodianTeamMemberId: true,
          },
        }),
        getWorkingHoursForOrganization(organizationId),
        getBookingSettingsForOrganization(organizationId),
      ]
    );

    const removeIntents = [
      "removeAsset",
      "removeKit",
      "bulk-remove-asset-or-kit",
    ];
    if (
      removeIntents.includes(intent) &&
      !canRemoveBookingItems({ access, bookingStatus: basicBookingInfo.status })
    ) {
      throw new ShelfError({
        cause: null,
        message:
          "Removing items is not allowed for the current status of the booking.",
        additionalData: {
          userId,
          id,
          intent,
          role: access.role,
          status: basicBookingInfo.status,
        },
        label: "Booking",
        status: 403,
        shouldBeCaptured: false,
      });
    }

    validateBookingOwnership({
      booking: basicBookingInfo,
      userId,
      access,
      action: INTENT_VERB[intent],
    });

    switch (intent) {
      case "save": {
        const prefs = await resolveUserFormatPrefsById(
          userId,
          getClientHint(request)
        );
        const parsedData = parseData(
          formData,
          BookingFormSchema({
            action: "save",
            status: basicBookingInfo.status,
            prefs,
            workingHours,
            bookingSettings,
            bypassTimeLimits: access.policy.bookings.bypassTimeLimits,
          }),
          {
            additionalData: { userId, id, organizationId, role: access.role },
          }
        );

        const formattedFrom = parsedData.startDate;
        const formattedTo = parsedData.endDate;

        const tags = buildTagsSet(parsedData.tags).set;

        const custodian = await resolveBookingCustodian({
          custodianTeamMemberId: parsedData.custodian.id,
          organizationId,
          userId,
          access,
          currentCustodianTeamMemberId: basicBookingInfo.custodianTeamMemberId,
        });

        const booking = await updateBasicBooking({
          id,
          organizationId,
          name: parsedData.name,
          description: parsedData.description,
          from: formattedFrom,
          to: formattedTo,
          custodianTeamMemberId: custodian.id,
          tags,
          userId,
          hints: getClientHint(request),
        });

        sendNotification({
          title: "预约已保存",
          message: "预约已成功保存。",
          icon: { name: "success", variant: "success" },
          senderId: userId,
        });

        return data(payload({ booking }), {
          headers,
        });
      }
      case "reserve": {
        const prefs = await resolveUserFormatPrefsById(
          userId,
          getClientHint(request)
        );

        const parsedData = parseData(
          formData,
          BookingFormSchema({
            prefs,
            action: "reserve",
            status: basicBookingInfo.status,
            workingHours,
            bookingSettings,
            bypassTimeLimits: access.policy.bookings.bypassTimeLimits,
          }),
          {
            additionalData: { userId, id, organizationId, role: access.role },
          }
        );

        const tags = buildTagsSet(parsedData.tags).set;

        const formattedFrom = parsedData.startDate;
        const formattedTo = parsedData.endDate;

        const custodian = await resolveBookingCustodian({
          custodianTeamMemberId: parsedData.custodian.id,
          organizationId,
          userId,
          access,
          currentCustodianTeamMemberId: basicBookingInfo.custodianTeamMemberId,
        });

        const booking = await reserveBooking({
          id,
          organizationId,
          name: parsedData.name,
          description: parsedData.description,
          from: formattedFrom,
          to: formattedTo,
          custodianTeamMemberId: custodian.id,
          hints: getClientHint(request),
          alertsOrgOnReservation:
            access.policy.notifications.reservationAlertsAdmins,
          actorApprovalSetting: access.policy.bookings.approvalSetting,
          tags,
          userId,
          seesAllBookings: access.bookings.seeAll,
        });

        const isPendingRequest = booking.approvedAt === null;
        sendNotification({
          title: isPendingRequest ? "申请已提交" : "预约已提交",
          message: isPendingRequest
            ? "你的借用申请正在等待审批，审核后会收到邮件通知。"
            : "预约已成功预留。",
          icon: { name: "success", variant: "success" },
          senderId: userId,
        });

        return data(payload({ booking }), {
          headers,
        });
      }
      case "checkOut": {
        assertQuickCheckoutAllowed({ access, bookingSettings });
        if (origin === "bookings-list") {
          await assertNoCheckoutSourceQuestions({
            organizationId,
            bookingId: id,
          });
        }

        const checkoutHints = getClientHint(request);

        let newEndDate: Date | null = null;
        if (checkoutIntentChoice === CheckoutIntentEnum["with-new-end-date"]) {
          const prefs = await resolveUserFormatPrefsById(userId, checkoutHints);
          const parsed = ExtendBookingSchema({
            workingHours,
            prefs,
            bookingSettings,
            bypassTimeLimits: access.policy.bookings.bypassTimeLimits,
          }).safeParse({
            startDate: DateTime.now()
              .setZone(prefs.timeZone)
              .toFormat(DATE_TIME_FORMAT),
            endDate: expiredCheckoutNewTo ?? "",
          });
          if (!parsed.success) {
            const { fieldErrors, formErrors } = parsed.error.flatten();
            const message =
              Object.values(fieldErrors).flat()[0] ??
              formErrors[0] ??
              "新的结束时间无效。";
            throw badRequest(message, {
              title: "请选择其他结束时间",
              additionalData: {
                userId,
                organizationId,
                [VALIDATION_ERROR]: { expiredCheckoutNewTo: { message } },
              },
            });
          }
          newEndDate = parsed.data.endDate;
        }

        const booking = await checkoutBooking({
          id,
          organizationId,
          hints: checkoutHints,
          intentChoice: checkoutIntentChoice,
          newEndDate,
          from: basicBookingInfo.from,
          to: basicBookingInfo.to,
          userId: user.id,
          seesAllBookings: access.bookings.seeAll,
          provenance: { surface: "web", method: "quick" },
          sourceLocations: parseSourceLocationsFromFormData(formData),
        });

        sendNotification({
          title: "预约已借出",
          message: "预约已成功借出。",
          icon: { name: "success", variant: "success" },
          senderId: userId,
        });

        return data(payload({ booking }), {
          headers,
        });
      }
      case "checkOutRemaining": {
        assertQuickCheckoutAllowed({ access, bookingSettings });
        if (origin === "bookings-list") {
          await assertNoCheckoutSourceQuestions({
            organizationId,
            bookingId: id,
          });
        }

        return await checkoutRemainingAssets({
          formData,
          request,
          bookingId: id,
          organizationId,
          userId,
          authSession,
          provenance: { surface: "web", method: "quick" },
        });
      }
      case "checkIn": {
        assertQuickCheckinAllowed({ access, bookingSettings });

        const specificAssetIds = formData.getAll(
          "specificAssetIds[]"
        ) as string[];

        const booking = await checkinBooking({
          id,
          organizationId,
          hints: getClientHint(request),
          intentChoice: checkinIntentChoice,
          userId: user.id,
          specificAssetIds:
            specificAssetIds.length > 0 ? specificAssetIds : undefined,
          provenance: { surface: "web", method: "quick" },
        });

        sendNotification({
          title: "预约已归还",
          message: "预约已成功归还。",
          icon: { name: "success", variant: "success" },
          senderId: userId,
        });

        return data(payload({ booking, success: true }), {
          headers,
        });
      }
      case "partial-checkin": {
        return await checkinAssets({
          formData,
          request,
          bookingId: id,
          organizationId,
          userId,
          authSession,
          provenance: { surface: "web", method: "selected" },
        });
      }
      case "partial-checkout": {
        return await checkoutAssets({
          formData,
          request,
          bookingId: id,
          organizationId,
          userId,
          authSession,
          provenance: { surface: "web", method: "selected" },
        });
      }
      case "removeAsset": {
        const { assetId } = parseData(
          formData,
          z.object({
            assetId: z.string(),
          }),
          {
            additionalData: { userId, id, organizationId, role: access.role },
          }
        );

        const asset = await db.asset.findUnique({
          where: { id: assetId, organizationId },
          select: { id: true, title: true },
        });

        const b = await removeAssets({
          booking: { id, assetIds: [assetId as string] },
          standaloneAssetIds: [assetId as string],
          firstName: user?.firstName || "",
          lastName: user?.lastName || "",
          displayName: user?.displayName ?? null,
          userId,
          organizationId,
          assets: asset ? [asset] : [],
        });

        void sendBookingUpdatedEmail({
          bookingId: id,
          organizationId,
          userId,
          changes: [
            "An asset was removed from the booking. View booking activity for full details",
          ],
          hints: getClientHint(request),
        });

        sendNotification({
          title: "设备已移除",
          message: "设备已从预约中移除。",
          icon: { name: "success", variant: "success" },
          senderId: userId,
        });

        return data(payload({ booking: b }), {
          headers,
        });
      }
      case "archive": {
        await archiveBooking({ id, organizationId, userId: user.id });

        sendNotification({
          title: "预约已归档",
          message: "预约已成功归档。",
          icon: { name: "success", variant: "success" },
          senderId: userId,
        });

        return data(payload({ success: true }), { headers });
      }
      case "discard-draft": {
        await archiveBooking({
          id,
          organizationId,
          userId: user.id,
          discardDraft: true,
        });

        sendNotification({
          title: "草稿已丢弃",
          message:
            "草稿已归档，仍可在已归档预约中查看。",
          icon: { name: "success", variant: "success" },
          senderId: userId,
        });

        return data(payload({ success: true }), { headers });
      }
      case "cancel": {
        const { cancellationReason } = parseData(
          formData,
          CancelBookingSchema,
          {
            additionalData: { userId, id, organizationId, role: access.role },
          }
        );
        const cancelledBooking = await cancelBooking({
          id,
          organizationId,
          hints: getClientHint(request),
          userId: user.id,
          cancellationReason,
        });

        const actor = wrapUserLinkForNote({ ...user, id: userId });
        const cancelledBookingLink = wrapLinkForNote(
          `/bookings/${cancelledBooking.id}`,
          cancelledBooking.name.trim()
        );
        await createNotes({
          content: `${actor} 取消了预约 ${cancelledBookingLink}。${
            cancellationReason ? `\n\n原因：${cancellationReason}` : ""
          }`,
          type: "UPDATE",
          userId,
          assetIds: [
            ...new Set(
              cancelledBooking.bookingAssets.map(
                (ba: { assetId: string }) => ba.assetId
              )
            ),
          ],
          organizationId,
        });

        sendNotification({
          title: "预约已取消",
          message: "预约已成功取消",
          icon: { name: "success", variant: "success" },
          senderId: userId,
        });

        return data(payload({ success: true }), {
          headers,
        });
      }
      case "removeKit": {
        const { kitId } = parseData(formData, z.object({ kitId: z.string() }), {
          additionalData: { userId, id, organizationId, role: access.role },
        });

        const kit = await db.kit.findUniqueOrThrow({
          where: { id: kitId, organizationId },
          select: {
            id: true,
            name: true,
            assetKits: { select: { asset: { select: { id: true } } } },
          },
        });

        const b = await removeAssets({
          booking: {
            id,
            assetIds: kit.assetKits.map((ak) => ak.asset.id),
          },
          firstName: user?.firstName || "",
          lastName: user?.lastName || "",
          displayName: user?.displayName ?? null,
          userId,
          kitIds: [kitId],
          kits: [{ id: kit.id, name: kit.name }],
          assets: [],
          organizationId,
        });

        void sendBookingUpdatedEmail({
          bookingId: id,
          organizationId,
          userId,
          changes: [
            "A kit was removed from the booking. View booking activity for full details",
          ],
          hints: getClientHint(request),
        });

        sendNotification({
          title: "套件已移除",
          message: "套件已从预约中移除。",
          icon: { name: "success", variant: "success" },
          senderId: userId,
        });

        return data(payload({ booking: b }), {
          headers,
        });
      }
      case "approve-booking": {
        const { reviewedVersion } = parseData(formData, ApproveBookingSchema, {
          additionalData: { userId, id, organizationId },
        });
        if (!reviewedVersion) {
          throw new ShelfError({
            cause: null,
            label: "Booking",
            status: 400,
            shouldBeCaptured: false,
            message:
              "This booking request changed since you opened it. Reload it and review it again before approving.",
          });
        }
        await approveBooking({
          id,
          organizationId,
          userId,
          hints: getClientHint(request),
          reviewedVersion,
        });

        sendNotification({
          title: "预约已审批",
          message: "预约申请已成功通过。",
          icon: { name: "success", variant: "success" },
          senderId: userId,
        });

        return payload({ success: true });
      }
      case "revert-to-draft": {
        const { revertReason } = parseData(formData, RevertToDraftSchema, {
          additionalData: { userId, id, organizationId },
        });
        await revertBookingToDraft({
          id,
          organizationId,
          userId,
          hints: getClientHint(request),
          reason: revertReason,
        });

        sendNotification({
          title: "预约已恢复",
          message: "预约已成功恢复为草稿。",
          icon: { name: "success", variant: "success" },
          senderId: userId,
        });

        return payload({ success: true });
      }
      case "extend-booking": {
        const hints = getClientHint(request);

        const prefs = await resolveUserFormatPrefsById(userId, hints);

        const { endDate } = parseData(
          formData,
          ExtendBookingSchema({
            workingHours,
            prefs,
            bookingSettings,
            bypassTimeLimits: access.policy.bookings.bypassTimeLimits,
          }),
          {
            additionalData: { userId, organizationId },
          }
        );

        const { jobsRescheduled } = await extendBooking({
          id,
          organizationId,
          hints,
          prefs,
          newEndDate: endDate,
          userId,
          access,
          roles:
            userOrganizations.find((o) => o.organization.id === organizationId)
              ?.roles ?? [],
        });

        sendNotification(
          jobsRescheduled
            ? {
                title: "结束时间已修改",
                message: "预约的结束时间已更新为新的时间。",
                icon: { name: "success", variant: "success" },
                senderId: userId,
              }
            : {
                title: "结束时间已修改，但未能安排归还提醒",
                message:
                  "预约的结束时间已更新，但归还提醒未能安排成功，所以到期后不会自动变为已超期。请再次修改结束时间重试。",
                icon: { name: "x", variant: "error" },
                senderId: userId,
              }
        );

        return payload({ success: true });
      }
      case "updateNotificationRecipients": {
        if (!access.policy.notifications.manageBookingRecipients) {
          throw new ShelfError({
            cause: null,
            message:
              "You do not have permission to manage notification recipients.",
            label: "Booking",
            shouldBeCaptured: false,
            status: 403,
          });
        }

        const recipientIdsRaw = formData.get(
          "notificationRecipientIds"
        ) as string;
        const teamMemberIds = recipientIdsRaw
          ? recipientIdsRaw.split(",").filter(Boolean)
          : [];

        await updateBookingNotificationRecipients({
          bookingId: id,
          organizationId,
          teamMemberIds,
        });

        sendNotification({
          title: "通知设置已更新",
          message: "预约通知接收人已更新。",
          icon: { name: "success", variant: "success" },
          senderId: userId,
        });

        return data(payload({ success: true }), { headers });
      }
      case "bulk-remove-asset-or-kit": {
        const { assetOrKitIds, standaloneAssetIds: selectedStandaloneIds } =
          parseData(formData, BulkRemoveAssetsAndKitSchema);

        const assets = await db.asset.findMany({
          where: { id: { in: assetOrKitIds }, organizationId },
          select: { id: true, title: true },
        });

        const kits = await db.kit.findMany({
          where: { id: { in: assetOrKitIds }, organizationId },
          select: {
            id: true,
            name: true,
            assetKits: { select: { asset: { select: { id: true } } } },
          },
        });

        const kitAssetIds = kits.flatMap((kit) =>
          kit.assetKits.map((ak) => ak.asset.id)
        );

        const orgScopedAssetIds = new Set(assets.map((asset) => asset.id));
        const standaloneAssetIds =
          selectedStandaloneIds.length > 0
            ? selectedStandaloneIds.filter((assetId) =>
                orgScopedAssetIds.has(assetId)
              )
            : assets
                .filter((asset) => !kitAssetIds.includes(asset.id))
                .map((asset) => asset.id);

        const standaloneAssets = assets.filter((asset) =>
          standaloneAssetIds.includes(asset.id)
        );

        const allAssetIdsToRemove = [
          ...new Set([...standaloneAssetIds, ...kitAssetIds]),
        ];

        const b = await removeAssets({
          booking: { id, assetIds: allAssetIdsToRemove },
          standaloneAssetIds,
          kitIds: kits.map((k) => k.id),
          kits: kits.map((kit) => ({ id: kit.id, name: kit.name })),
          assets: standaloneAssets.map((asset) => ({
            id: asset.id,
            title: asset.title,
          })),
          firstName: user?.firstName || "",
          lastName: user?.lastName || "",
          displayName: user?.displayName ?? null,
          userId,
          organizationId,
        });

        void sendBookingUpdatedEmail({
          bookingId: id,
          organizationId,
          userId,
          changes: [
            "Assets and/or kits were removed from the booking. View booking activity for full details",
          ],
          hints: getClientHint(request),
        });

        const removedCount = standaloneAssets.length + kits.length;
        sendNotification({
          title: removedCount === 1 ? "已移除 1 项" : `已移除 ${removedCount} 项`,
          message:
            removedCount === 1
              ? "所选项目已从预约中移除。"
              : `${removedCount} 项已从预约中移除。`,
          icon: { name: "success", variant: "success" },
          senderId: userId,
        });

        return data(payload({ booking: b, success: true }), { headers });
      }
      default: {
        checkExhaustiveSwitch(intent);
        return payload(null);
      }
    }
  } catch (cause) {
    const reason = makeShelfError(
      cause,
      { userId, id },
      !isZodValidationError(cause)
    );
    return data(error(reason), { status: reason.status });
  }
}

export default function BookingPage() {
  const matches = useMatches();
  const currentRoute: RouteHandleWithName = matches[matches.length - 1];

  const shouldRenderOutlet = [
    "booking.overview.scan-assets",
    "booking.overview.checkin-assets",
    "booking.overview.fulfil-and-checkout",
    "booking.overview.checkout-assets",
  ].includes(currentRoute?.handle?.name);

  return shouldRenderOutlet ? (
    <Outlet />
  ) : (
    <div>
      <BookingPageContent />
      <ContextualModal />
      <ContextualSidebar />
    </div>
  );
}

export const ErrorBoundary = () => <ErrorContent />;
