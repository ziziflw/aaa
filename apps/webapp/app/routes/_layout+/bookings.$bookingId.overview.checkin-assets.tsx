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
import PartialCheckinDrawer from "~/components/scanner/drawer/uses/partial-checkin-drawer";
import { db } from "~/database/db.server";
import { useBookingCheckinSessionInitialization } from "~/hooks/use-booking-checkin-session-initialization";
import { useFillViewportHeight } from "~/hooks/use-fill-viewport-height";
import { useScannerCameraId } from "~/hooks/use-scanner-camera-id";
import { resolveAssetImage } from "~/modules/asset/image-resolution";
import { isQuantityTracked } from "~/modules/asset/utils";
import {
  attributeCategorizedDispositionsByBookingAsset,
  checkinAssets,
  getBooking,
  getDetailedPartialCheckinData,
} from "~/modules/booking/service.server";
import { calculatePartialCheckinProgress } from "~/modules/booking/utils.server";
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

async function assertUserCanCheckinBooking({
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

  const canCheckin = canPartialCheckInOut({
    access,
    booking: {
      status: booking.status,
      custodianUserId: booking.custodianUserId,
    },
    userId,
    direction: "checkin",
  });

  if (!canCheckin) {
    throw new ShelfError({
      cause: null,
      message:
        "You cannot check in assets for this booking at the moment. The booking may not be ongoing or you may not have permission to manage its assets.",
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
        action: PermissionAction.checkin,
      });

    const booking = await assertUserCanCheckinBooking({
      bookingId,
      organizationId,
      userId,
      access,
      userOrganizations,
      request,
    });

    const { checkedInAssetIds, partialCheckinDetails } =
      await getDetailedPartialCheckinData(booking.id);

    const totalBookingAssets = await db.bookingAsset.count({
      where: {
        bookingId: booking.id,
      },
    });

    const partialCheckinProgress = calculatePartialCheckinProgress(
      totalBookingAssets,
      checkedInAssetIds,
      booking.status
    );

    const qtyTrackedAssets = booking.bookingAssets.filter((ba) =>
      isQuantityTracked(ba.asset)
    );
    const qtyAssetIds = qtyTrackedAssets.map((ba) => ba.assetId);

    const dispositionLogs =
      qtyAssetIds.length > 0
        ? await db.consumptionLog.findMany({
            where: {
              bookingId: booking.id,
              assetId: { in: qtyAssetIds },
              category: { in: ["RETURN", "CONSUME", "LOSS", "DAMAGE"] },
            },
            select: {
              assetId: true,
              category: true,
              quantity: true,
              bookingAssetId: true,
            },
          })
        : [];

    const logsByAsset = new Map<
      string,
      Array<{
        bookingAssetId: string | null;
        category: "RETURN" | "CONSUME" | "LOSS" | "DAMAGE";
        quantity: number;
      }>
    >();
    for (const log of dispositionLogs) {
      const arr = logsByAsset.get(log.assetId) ?? [];
      arr.push({
        bookingAssetId: log.bookingAssetId ?? null,
        category: log.category as "RETURN" | "CONSUME" | "LOSS" | "DAMAGE",
        quantity: log.quantity,
      });
      logsByAsset.set(log.assetId, arr);
    }

    const loggedByBookingAssetId = new Map<string, number>();
    const breakdownByBookingAssetId = new Map<
      string,
      { returned: number; consumed: number; lost: number; damaged: number }
    >();
    const rowsByAsset = new Map<
      string,
      Array<{
        id: string;
        quantity: number;
        assetKitId: string | null;
      }>
    >();
    for (const ba of qtyTrackedAssets) {
      const arr = rowsByAsset.get(ba.assetId) ?? [];
      arr.push({
        id: ba.id,
        quantity: ba.quantity,
        assetKitId: ba.assetKitId ?? null,
      });
      rowsByAsset.set(ba.assetId, arr);
    }
    for (const [assetId, rows] of rowsByAsset) {
      const attributed = attributeCategorizedDispositionsByBookingAsset({
        bookingAssetRows: rows,
        consumptionLogs: logsByAsset.get(assetId) ?? [],
      });
      for (const [bookingAssetId, b] of attributed) {
        breakdownByBookingAssetId.set(bookingAssetId, b);
        loggedByBookingAssetId.set(
          bookingAssetId,
          b.returned + b.consumed + b.lost + b.damaged
        );
      }
    }

    const qtyRemainingByBookingAssetId: Record<
      string,
      {
        booked: number;
        logged: number;
        remaining: number;
        consumptionType: "ONE_WAY" | "TWO_WAY" | null;
      }
    > = {};

    const qtyRemainingByAssetId: Record<
      string,
      {
        booked: number;
        logged: number;
        remaining: number;
        consumptionType: "ONE_WAY" | "TWO_WAY" | null;
      }
    > = {};

    for (const ba of qtyTrackedAssets) {
      const booked = ba.quantity ?? 0;
      const logged = loggedByBookingAssetId.get(ba.id) ?? 0;
      qtyRemainingByBookingAssetId[ba.id] = {
        booked,
        logged,
        remaining: Math.max(0, booked - logged),
        consumptionType:
          (ba.asset.consumptionType as "ONE_WAY" | "TWO_WAY" | null) ?? null,
      };

      const aggregate = qtyRemainingByAssetId[ba.assetId] ?? {
        booked: 0,
        logged: 0,
        remaining: 0,
        consumptionType:
          (ba.asset.consumptionType as "ONE_WAY" | "TWO_WAY" | null) ?? null,
      };
      aggregate.booked += booked;
      aggregate.logged += logged;
      aggregate.remaining = Math.max(0, aggregate.booked - aggregate.logged);
      qtyRemainingByAssetId[ba.assetId] = aggregate;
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

        if (asset.type === "QUANTITY_TRACKED") {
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
            breakdown: breakdownByBookingAssetId.get(ba.id) ?? {
              returned: 0,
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
          alreadyCheckedIn: Boolean(partialCheckinDetails[asset.id]),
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

    const title = `扫码归还 | ${booking.name}`;
    const header: HeaderData = {
      title,
    };

    return payload({
      title,
      header,
      booking,
      partialCheckinProgress,
      partialCheckinDetails,
      qtyRemainingByAssetId,
      qtyRemainingByBookingAssetId,
      expectedAssets,
      expectedKits,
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
        action: PermissionAction.checkin,
      });

    await assertUserCanCheckinBooking({
      bookingId,
      organizationId,
      userId,
      access,
      userOrganizations,
      request,
    });

    const formData = await request.formData();

    return await checkinAssets({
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
  breadcrumb: () => "扫码归还设备",
  name: "booking.overview.checkin-assets",
};

export default function CheckinAssetsFromBooking() {
  const { booking, expectedAssets } = useLoaderData<typeof loader>();
  const addItem = useSetAtom(addScannedItemAtom);
  const navigation = useNavigation();
  const isLoading = isFormProcessing(navigation.state);

  useBookingCheckinSessionInitialization({
    draftScope: "checkin",
    session: {
      bookingId: booking.id,
      bookingName: booking.name,
      status: booking.status,
      expectedCount: expectedAssets.length,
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

      <PartialCheckinDrawer isLoading={isLoading} defaultExpanded={true} />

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
