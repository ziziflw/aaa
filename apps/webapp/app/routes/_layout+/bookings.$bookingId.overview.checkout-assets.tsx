import { AssetType } from "@prisma/client";
import { useSetAtom } from "jotai";
import type {
  MetaFunction,
  LoaderFunctionArgs,
  ActionFunctionArgs,
  LinksFunction,
} from "react-router";
import { data, useLoaderData, useNavigation } from "react-router";
import { z } from "zod";
import type { BookingExpectedAsset } from "~/atoms/qr-scanner";
import { addScannedItemAtom } from "~/atoms/qr-scanner";
import Header from "~/components/layout/header";
import type { HeaderData } from "~/components/layout/header/types";
import type { OnCodeDetectionSuccessProps } from "~/components/scanner/code-scanner";
import { CodeScanner } from "~/components/scanner/code-scanner";
import PartialCheckoutDrawer from "~/components/scanner/drawer/uses/partial-checkout-drawer";
import { db } from "~/database/db.server";
import { useBookingCheckinSessionInitialization } from "~/hooks/use-booking-checkin-session-initialization";
import { useFillViewportHeight } from "~/hooks/use-fill-viewport-height";
import { useScannerCameraId } from "~/hooks/use-scanner-camera-id";
import { resolveAssetImage } from "~/modules/asset/image-resolution";
import { getCheckoutSourceQuestions } from "~/modules/booking/checkout-source-location.server";
import { outranksReservations } from "~/modules/booking/helpers";
import {
  checkoutAssets,
  computeBookingAssetRemainingToCheckOut,
  computeBookingAssetSliceRemainingToCheckOut,
  findKitsBookedElsewhere,
  getBooking,
  getDetailedPartialCheckoutData,
  getPartiallyCheckedInAssetIds,
  assertRequestMayBeCheckedOut,
} from "~/modules/booking/service.server";
import scannerCss from "~/styles/scanner.css?url";
import { appendToMetaTitle } from "~/utils/append-to-meta-title";

import { makeShelfError, ShelfError } from "~/utils/error";
import { isFormProcessing } from "~/utils/form";
import { assertIsPost, payload, error, getParams } from "~/utils/http.server";
import {
  PermissionAction,
  PermissionEntity,
} from "~/utils/permissions/permission.data";
import { canPartialCheckInOut } from "~/utils/permissions/role-access";
import type { RoleAccess } from "~/utils/permissions/role-access";
import { requirePermission } from "~/utils/roles.server";
import { scanSaveError } from "~/utils/scan-save-error.server";
import { keepScanListOnSubmitFailure } from "~/utils/scan-submit-failure";

export const links: LinksFunction = () => [
  { rel: "stylesheet", href: scannerCss },
];

async function assertUserCanCheckoutBooking({
  bookingId,
  organizationId,
  userId,
  access,
  userOrganizations,
  request,
}: {
  bookingId: string;
  organizationId: string;
  userId: string;
  access: RoleAccess;
  userOrganizations: Awaited<
    ReturnType<typeof requirePermission>
  >["userOrganizations"];
  request: Request;
}) {
  const booking = await getBooking({
    id: bookingId,
    organizationId,
    userOrganizations,
    request,
  });

  const canCheckout = canPartialCheckInOut({
    access,
    booking: {
      status: booking.status,
      custodianUserId: booking.custodianUserId,
    },
    userId,
    direction: "checkout",
  });

  if (!canCheckout) {
    throw new ShelfError({
      cause: null,
      message:
        "You cannot check out assets for this booking at the moment. The booking may not be reservable/ongoing or you may not have permission to manage its assets.",
      label: "Booking",
      status: 403,
      shouldBeCaptured: false,
    });
  }

  return booking;
}

export async function loader({ context, request, params }: LoaderFunctionArgs) {
  const authSession = context.getSession();
  const { userId } = authSession;

  const { bookingId } = getParams(params, z.object({ bookingId: z.string() }), {
    additionalData: { userId },
  });

  try {
    const { organizationId, access, userOrganizations } =
      await requirePermission({
        userId,
        request,
        entity: PermissionEntity.booking,
        action: PermissionAction.checkout,
      });

    const booking = await assertUserCanCheckoutBooking({
      bookingId,
      organizationId,
      userId,
      access,
      userOrganizations,
      request,
    });

    await assertRequestMayBeCheckedOut({
      bookingId: booking.id,
      organizationId,
    });

    const { checkedOutAssetIds } = await getDetailedPartialCheckoutData({
      bookingId: booking.id,
      organizationId,
    });

    const checkedInAssetIds = await getPartiallyCheckedInAssetIds(booking.id);

    const qtyAssetIds = booking.bookingAssets
      .filter((ba) => ba.asset?.type === AssetType.QUANTITY_TRACKED)
      .map((ba) => ba.assetId);
    const uniqueQtyAssetIds = [...new Set(qtyAssetIds)];
    const remainingToCheckOutByAsset: Record<string, number> = {};
    for (const assetId of uniqueQtyAssetIds) {
      remainingToCheckOutByAsset[assetId] =
        await computeBookingAssetRemainingToCheckOut(db, booking.id, assetId);
    }

    const qtySlices = booking.bookingAssets.filter(
      (ba) => ba.asset?.type === AssetType.QUANTITY_TRACKED
    );
    const sliceRemainingPairs = await Promise.all(
      qtySlices.map(async (ba) => {
        const remaining = await computeBookingAssetSliceRemainingToCheckOut(
          db,
          booking.id,
          ba.id
        );
        return [ba.id, remaining] as const;
      })
    );
    const qtyRemainingByBookingAssetId: Record<
      string,
      {
        booked: number;
        logged: number;
        remaining: number;
        consumptionType: "ONE_WAY" | "TWO_WAY" | null;
      }
    > = {};
    for (const ba of qtySlices) {
      const pair = sliceRemainingPairs.find(([id]) => id === ba.id);
      const remaining = pair ? pair[1] : 0;
      const booked = ba.quantity ?? 0;
      const logged = Math.max(0, booked - remaining);
      qtyRemainingByBookingAssetId[ba.id] = {
        booked,
        logged,
        remaining,
        consumptionType:
          (ba.asset.consumptionType as "ONE_WAY" | "TWO_WAY" | null) ?? null,
      };
    }

    const expectedAssets: BookingExpectedAsset[] = booking.bookingAssets.map(
      (ba) => {
        const asset = ba.asset;
        const sourceKit = ba.assetKitId
          ? asset.assetKits.find((ak) => ak.id === ba.assetKitId)?.kit ?? null
          : null;
        const base = {
          id: asset.id,
          bookingAssetId: ba.id,
          title: asset.title,
          ...(() => {
            const image = resolveAssetImage({
              mainImage: asset.mainImage ?? null,
              thumbnailImage: asset.thumbnailImage ?? null,
              assetModel: asset.assetModel ?? null,
            });
            const isPlaceholder = image.source === "placeholder";
            return {
              mainImage: isPlaceholder ? null : image.fullUrl,
              thumbnailImage: isPlaceholder ? null : image.thumbnailUrl,
            };
          })(),
          kitId: sourceKit?.id ?? null,
          kitName: sourceKit?.name ?? null,
        };

        if (asset.type === AssetType.QUANTITY_TRACKED) {
          const qty = qtyRemainingByBookingAssetId[ba.id];
          const booked = qty?.booked ?? ba.quantity ?? 0;
          const logged = qty?.logged ?? 0;
          const remaining = qty?.remaining ?? Math.max(0, booked - logged);
          return {
            ...base,
            kind: "QUANTITY_TRACKED" as const,
            booked,
            logged,
            remaining,
            breakdown: {
              returned: logged,
              consumed: 0,
              lost: 0,
              damaged: 0,
            },
            consumptionType: qty?.consumptionType ?? null,
          };
        }

        return {
          ...base,
          kind: "INDIVIDUAL" as const,
          alreadyCheckedIn: checkedOutAssetIds.includes(asset.id),
        };
      }
    );

    const kitMap = new Map<
      string,
      {
        id: string;
        name: string;
        mainImage: string | null;
        assetIds: string[];
      }
    >();
    for (const ba of booking.bookingAssets) {
      const kit = ba.assetKitId
        ? ba.asset.assetKits.find((ak) => ak.id === ba.assetKitId)?.kit ?? null
        : null;
      const kitId = kit?.id ?? null;
      if (!kit || !kitId) continue;
      const entry = kitMap.get(kitId) ?? {
        id: kitId,
        name: kit.name,
        mainImage: kit.image ?? null,
        assetIds: [],
      };
      entry.assetIds.push(ba.asset.id);
      kitMap.set(kitId, entry);
    }
    const expectedKits = [...kitMap.values()];

    const title = `Scan assets to check out | ${booking.name}`;
    const header: HeaderData = {
      title,
    };

    const checkoutSourceQuestions = await getCheckoutSourceQuestions({
      organizationId,
      bookingId: booking.id,
    });

    const kitsBookedElsewhere = (
      await findKitsBookedElsewhere({
        slices: booking.bookingAssets.map((ba) => ({
          assetId: ba.assetId,
          assetKitId: ba.assetKitId,
          sourceKitId: ba.sourceKitId,
        })),
        bookingId: booking.id,
        from: booking.from,
        to: booking.to,
        organizationId,
        ignoreReservedConflicts: outranksReservations(booking.status),
      })
    ).map(({ id, assetIds }) => ({ id, assetIds }));

    return payload({
      title,
      header,
      booking,
      checkedOutAssetIds,
      checkedInAssetIds,
      remainingToCheckOutByAsset,
      expectedAssets,
      expectedKits,
      checkoutSourceQuestions,
      kitsBookedElsewhere,
    });
  } catch (cause) {
    const reason = makeShelfError(cause, { userId, bookingId });
    throw data(error(reason), { status: reason.status });
  }
}

export async function action({ context, request, params }: ActionFunctionArgs) {
  const authSession = context.getSession();
  const { userId } = authSession;

  const { bookingId } = getParams(params, z.object({ bookingId: z.string() }));

  try {
    assertIsPost(request);

    const { organizationId, access, userOrganizations } =
      await requirePermission({
        userId,
        request,
        entity: PermissionEntity.booking,
        action: PermissionAction.checkout,
      });

    await assertUserCanCheckoutBooking({
      bookingId,
      organizationId,
      userId,
      access,
      userOrganizations,
      request,
    });

    const formData = await request.formData();

    return await checkoutAssets({
      formData,
      request,
      bookingId,
      organizationId,
      userId,
      authSession,
      provenance: { surface: "web", method: "scanned" },
    });
  } catch (cause) {
    const reason = makeShelfError(cause, { userId, bookingId });
    return scanSaveError(reason);
  }
}

export const clientAction = keepScanListOnSubmitFailure;

export const meta: MetaFunction<typeof loader> = ({ data }) => [
  { title: data ? appendToMetaTitle(data.header.title) : "" },
];

export const handle = {
  breadcrumb: () => "扫码借出设备",
  name: "booking.overview.checkout-assets",
};

export default function CheckoutAssetsFromBooking() {
  const { booking, expectedAssets } = useLoaderData<typeof loader>();
  const addItem = useSetAtom(addScannedItemAtom);
  const navigation = useNavigation();
  const isLoading = isFormProcessing(navigation.state);

  useBookingCheckinSessionInitialization({
    draftScope: "checkout",
    session: {
      bookingId: booking.id,
      bookingName: booking.name,
      status: booking.status,
      expectedCount: booking.bookingAssets.length,
    },
    expectedAssets,
  });

  const { ref: scannerContainerRef, height } =
    useFillViewportHeight<HTMLDivElement>();

  const savedCameraId = useScannerCameraId();

  function handleCodeDetectionSuccess({
    value: qrId,
    error,
    type,
  }: OnCodeDetectionSuccessProps) {
    addItem(qrId, error, type);
  }

  return (
    <>
      <Header hidePageDescription />

      <PartialCheckoutDrawer isLoading={isLoading} defaultExpanded={true} />

      <div
        ref={scannerContainerRef}
        className="-mx-4 flex flex-col overflow-hidden"
        style={height === undefined ? undefined : { height: `${height}px` }}
      >
        <CodeScanner
          isLoading={isLoading}
          onCodeDetectionSuccess={handleCodeDetectionSuccess}
          backButtonText="预约"
          allowNonShelfCodes
          paused={false}
          setPaused={() => {}}
          savedCameraId={savedCameraId}
        />
      </div>
    </>
  );
}
