import { AssetStatus, AssetType, BookingStatus } from "@prisma/client";
import type { Asset, Booking, Prisma, User } from "@prisma/client";
import { DateTime } from "luxon";
import { redirect } from "react-router";
import { isBookingPendingApproval } from "~/utils/bookings";
import type { ErrorLabel } from "~/utils/error";
import { ShelfError } from "~/utils/error";
import { ALL_SELECTED_KEY } from "~/utils/list";
import type { RoleAccess } from "~/utils/permissions/role-access";

const label: ErrorLabel = "Booking";

export function getBookingOwnershipScope({
  access,
  userId,
}: {
  access: RoleAccess;
  userId?: User["id"];
}): Prisma.BookingWhereInput | null {
  if (access.bookings.writeAll) {
    return null;
  }

  if (!userId) {
    throw new ShelfError({
      cause: null,
      message:
        "Cannot resolve which bookings this user may act on. Please contact support.",
      additionalData: { role: access.role },
      label,
    });
  }

  return { OR: [{ creatorId: userId }, { custodianUserId: userId }] };
}

export function assertBulkSelectionWithinOwnership({
  bookingIds,
  foundIds,
  access,
  action,
}: {
  bookingIds: Booking["id"][];
  foundIds: Booking["id"][];
  access: RoleAccess;
  action: string;
}): void {
  if (access.bookings.writeAll || bookingIds.includes(ALL_SELECTED_KEY)) {
    return;
  }
  const found = new Set(foundIds);
  if (bookingIds.every((id) => found.has(id))) {
    return;
  }
  throw new ShelfError({
    cause: null,
    message: `You can only ${action} bookings you created or hold.`,
    label,
    status: 403,
    shouldBeCaptured: false,
  });
}

export function isBookingExpired({ to }: { to: NonNullable<Booking["to"]> }) {
  try {
    const end = DateTime.fromJSDate(to);
    const now = DateTime.now();

    return end < now;
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: "Something went wrong while checking if the booking is expired.",
      label,
    });
  }
}

export function calculatePartialCheckinProgress(
  totalAssets: number,
  checkedInAssetIds: string[],
  bookingStatus?: BookingStatus
) {
  if (
    bookingStatus === BookingStatus.COMPLETE ||
    bookingStatus === BookingStatus.ARCHIVED
  ) {
    return {
      totalAssets,
      checkedInCount: totalAssets,
      uncheckedCount: 0,
      progressPercentage: 100,
      hasPartialCheckins: totalAssets > 0,
      checkedInAssetIds,
      countMode: "assets" as const,
    };
  }

  const checkedInCount = checkedInAssetIds.length;
  const uncheckedCount = totalAssets - checkedInCount;
  const progressPercentage =
    totalAssets > 0 ? Math.round((checkedInCount / totalAssets) * 100) : 0;
  const hasPartialCheckins = checkedInCount > 0;

  return {
    totalAssets,
    checkedInCount,
    uncheckedCount,
    progressPercentage,
    hasPartialCheckins,
    checkedInAssetIds,
    countMode: "assets" as const,
  };
}

export function calculateUnitCheckinProgress(
  bookingAssets: { id: string; kitId: string | null }[],
  checkedInAssetIds: string[],
  bookingStatus?: BookingStatus
) {
  const checkedInSet = new Set(checkedInAssetIds);

  const standaloneAssets = bookingAssets.filter(
    (asset) => asset.kitId === null
  );
  const standaloneTotal = standaloneAssets.length;
  const standaloneCheckedIn = standaloneAssets.filter((asset) =>
    checkedInSet.has(asset.id)
  ).length;

  const kitGroups = new Map<string, string[]>();
  for (const asset of bookingAssets) {
    if (asset.kitId === null) {
      continue;
    }
    const existing = kitGroups.get(asset.kitId);
    if (existing) {
      existing.push(asset.id);
    } else {
      kitGroups.set(asset.kitId, [asset.id]);
    }
  }

  const distinctKits = kitGroups.size;
  let fullyCheckedInKits = 0;
  for (const assetIds of kitGroups.values()) {
    if (assetIds.every((assetId) => checkedInSet.has(assetId))) {
      fullyCheckedInKits += 1;
    }
  }

  const totalAssets = standaloneTotal + distinctKits;

  if (
    bookingStatus === BookingStatus.COMPLETE ||
    bookingStatus === BookingStatus.ARCHIVED
  ) {
    return {
      totalAssets,
      checkedInCount: totalAssets,
      uncheckedCount: 0,
      progressPercentage: 100,
      hasPartialCheckins: totalAssets > 0,
      checkedInAssetIds,
      countMode: "units" as const,
    };
  }

  const checkedInCount = standaloneCheckedIn + fullyCheckedInKits;
  const uncheckedCount = totalAssets - checkedInCount;
  const progressPercentage =
    totalAssets > 0 ? Math.round((checkedInCount / totalAssets) * 100) : 0;
  const hasPartialCheckins = checkedInAssetIds.length > 0;

  return {
    totalAssets,
    checkedInCount,
    uncheckedCount,
    progressPercentage,
    hasPartialCheckins,
    checkedInAssetIds,
    countMode: "units" as const,
  };
}

type LifecycleAsset = {
  id: string;
  kitId: string | null;
  status: AssetStatus;
  assetType?: AssetType;
  bookedQuantity?: number;
  checkedOutQuantity?: number;
  dispositionedQuantity?: number;
  sliceCheckedOut?: boolean;
  sliceCheckedIn?: boolean;
  dispatchedQuantity?: number;
};

export type BookingLifecycleProgress = {
  totalUnits: number;
  bookedCount: number;
  partialCount: number;
  checkedOutCount: number;
  returnedCount: number;
  checkoutProgressCount: number;
  checkoutProgressPercentage: number;
  checkinProgressCount: number;
  checkinProgressPercentage: number;
  hasPartialCheckouts: boolean;
  hasPartialCheckins: boolean;
  countMode: "assets" | "units";
};

export function calculateBookingLifecycleProgress({
  bookingAssets,
  checkedInAssetIds,
  checkedOutAssetIds = [],
  bookingStatus,
  archivedWithoutCheckin = false,
  countKitsAsSingleUnit = false,
}: {
  bookingAssets: LifecycleAsset[];
  checkedInAssetIds: string[];
  checkedOutAssetIds?: string[];
  bookingStatus?: BookingStatus;
  archivedWithoutCheckin?: boolean;
  countKitsAsSingleUnit?: boolean;
}): BookingLifecycleProgress {
  const countMode = countKitsAsSingleUnit ? "units" : "assets";
  const checkedInSet = new Set(checkedInAssetIds);
  const isFinal =
    bookingStatus === BookingStatus.COMPLETE ||
    bookingStatus === BookingStatus.ARCHIVED;
  const isPreCheckout =
    bookingStatus === BookingStatus.DRAFT ||
    bookingStatus === BookingStatus.RESERVED ||
    bookingStatus === BookingStatus.CANCELLED ||
    (bookingStatus === BookingStatus.ARCHIVED && archivedWithoutCheckin);

  const checkedOutSet = new Set(checkedOutAssetIds);
  const wasCheckedOut = (id: string) =>
    checkedOutAssetIds.length === 0 || checkedOutSet.has(id);

  type Bucket = "booked" | "partial" | "checkedOut" | "returned";

  const individualBucketOf = (
    a: LifecycleAsset
  ): Exclude<Bucket, "partial"> => {
    if (isFinal) {
      const reconciled = (a.sliceCheckedIn ?? false) || checkedInSet.has(a.id);
      const dispatched = a.sliceCheckedOut ?? wasCheckedOut(a.id);
      return reconciled || dispatched ? "returned" : "booked";
    }
    if (a.status === AssetStatus.CHECKED_OUT) return "checkedOut";
    if (checkedInSet.has(a.id)) return "returned";
    return "booked";
  };

  const wasAllAtOnceCheckout = checkedOutAssetIds.length === 0;
  const qtyBucketOf = (a: LifecycleAsset): Bucket => {
    const B = Math.max(0, a.bookedQuantity ?? 0);
    let C = Math.max(0, a.checkedOutQuantity ?? 0);
    const D = Math.max(0, a.dispositionedQuantity ?? 0);
    if (!isFinal && D === 0 && C < B) {
      const dispatchedNow =
        a.dispatchedQuantity !== undefined
          ? Math.min(a.dispatchedQuantity, B)
          : a.sliceCheckedOut === true || wasAllAtOnceCheckout
          ? B
          : C;
      if (dispatchedNow > C) C = dispatchedNow;
    }
    if (isFinal) {
      const dispatchedUnits =
        a.dispatchedQuantity !== undefined
          ? Math.min(a.dispatchedQuantity, B)
          : C > 0
          ? Math.min(C, B)
          : a.sliceCheckedOut === true
          ? B
          : 0;
      if (dispatchedUnits === 0) {
        return wasAllAtOnceCheckout && a.sliceCheckedOut === undefined
          ? "returned"
          : "booked";
      }
      if (D >= dispatchedUnits) return "returned";
      return D > 0 ? "partial" : "checkedOut";
    }
    if (B > 0 && D >= B) return "returned";
    if (B > 0 && C >= B && D < B) return "checkedOut";
    if ((C > 0 && C < B) || (D > 0 && D < B)) return "partial";
    return "booked";
  };

  const bucketOf = (a: LifecycleAsset): Bucket => {
    if (a.assetType === AssetType.QUANTITY_TRACKED) return qtyBucketOf(a);
    return individualBucketOf(a);
  };

  const resolveBucket = isPreCheckout ? (): "booked" => "booked" : bucketOf;

  let booked = 0;
  let partial = 0;
  let checkedOut = 0;
  let returned = 0;

  const tally = (bucket: Bucket) => {
    if (bucket === "booked") booked += 1;
    else if (bucket === "partial") partial += 1;
    else if (bucket === "checkedOut") checkedOut += 1;
    else returned += 1;
  };

  if (!countKitsAsSingleUnit) {
    for (const a of bookingAssets) tally(resolveBucket(a));
  } else {
    for (const a of bookingAssets.filter((x) => x.kitId === null)) {
      tally(resolveBucket(a));
    }
    const kitGroups = new Map<string, LifecycleAsset[]>();
    for (const a of bookingAssets) {
      if (a.kitId === null) continue;
      const g = kitGroups.get(a.kitId);
      if (g) g.push(a);
      else kitGroups.set(a.kitId, [a]);
    }
    for (const group of kitGroups.values()) {
      const buckets = new Set(group.map(resolveBucket));
      if (buckets.has("partial")) {
        tally("partial");
        continue;
      }
      if (buckets.size === 1) {
        tally([...buckets][0]);
        continue;
      }
      tally("booked");
    }
  }

  const totalUnits = booked + partial + checkedOut + returned;

  if (isFinal) {
    const checkoutProgressCount = partial + checkedOut + returned;
    const pctFinal = (n: number) =>
      totalUnits > 0 ? Math.round((n / totalUnits) * 100) : 0;

    return {
      totalUnits,
      bookedCount: booked,
      partialCount: partial,
      checkedOutCount: checkedOut,
      returnedCount: returned,
      checkoutProgressCount,
      checkoutProgressPercentage: pctFinal(checkoutProgressCount),
      checkinProgressCount: returned,
      checkinProgressPercentage: pctFinal(returned),
      hasPartialCheckouts: checkoutProgressCount > 0,
      hasPartialCheckins: returned > 0,
      countMode,
    };
  }

  const checkoutProgressCount = partial + checkedOut + returned;
  const pct = (n: number) =>
    totalUnits > 0 ? Math.round((n / totalUnits) * 100) : 0;

  return {
    totalUnits,
    bookedCount: booked,
    partialCount: partial,
    checkedOutCount: checkedOut,
    returnedCount: returned,
    checkoutProgressCount,
    checkoutProgressPercentage: pct(checkoutProgressCount),
    checkinProgressCount: returned,
    checkinProgressPercentage: pct(returned),
    hasPartialCheckouts: checkoutProgressCount > 0,
    hasPartialCheckins: returned > 0,
    countMode,
  };
}

export function getBookingStatusRedirect({
  bookingId,
  booking,
  currentStatusParam,
  isMainBookingPage,
}: {
  bookingId: string;
  booking: Pick<Booking, "id" | "status"> & {
    bookingAssets: { asset: Pick<Asset, "status"> }[];
  };
  currentStatusParam: string | null;
  isMainBookingPage: boolean;
}) {
  if (!isMainBookingPage) {
    return null;
  }

  if (!currentStatusParam && ["ONGOING", "OVERDUE"].includes(booking.status)) {
    const hasCheckedOutAssets = booking.bookingAssets.some(
      (ba) => ba.asset.status === AssetStatus.CHECKED_OUT
    );

    if (hasCheckedOutAssets) {
      return redirect(
        `/bookings/${bookingId}?status=${AssetStatus.CHECKED_OUT}`
      );
    }
  }

  if (
    currentStatusParam === AssetStatus.CHECKED_OUT &&
    booking.status === BookingStatus.COMPLETE
  ) {
    return redirect(`/bookings/${bookingId}`);
  }

  return null;
}

export function createBookingConflictConditions({
  currentBookingId,
  fromDate,
  toDate,
  includeCurrentBooking = false,
}: {
  currentBookingId: string;
  fromDate?: Date | string | null;
  toDate?: Date | string | null;
  includeCurrentBooking?: boolean;
}): Prisma.Asset$bookingAssetsArgs {
  const bookingWhere: Prisma.BookingWhereInput =
    fromDate && toDate
      ? {
          OR: [
            {
              status: BookingStatus.RESERVED,
              ...(includeCurrentBooking
                ? {}
                : { id: { not: currentBookingId } }),
              OR: [
                {
                  from: { lte: toDate },
                  to: { gte: fromDate },
                },
                {
                  from: { gte: fromDate },
                  to: { lte: toDate },
                },
              ],
            },
            {
              status: { in: [BookingStatus.ONGOING, BookingStatus.OVERDUE] },
              ...(includeCurrentBooking
                ? {}
                : { id: { not: currentBookingId } }),
              OR: [
                {
                  from: { lte: toDate },
                  to: { gte: fromDate },
                },
                {
                  from: { gte: fromDate },
                  to: { lte: toDate },
                },
              ],
            },
          ],
        }
      : {};

  return {
    where: {
      booking: bookingWhere,
    },
    select: {
      id: true,
      quantity: true,
      booking: {
        select: { id: true, status: true, name: true },
      },
    },
  };
}

export function stillOutOnOverdueKitSlice({
  currentBookingId,
  organizationId,
}: {
  currentBookingId: string;
  organizationId?: string;
}): Prisma.BookingAssetWhereInput {
  return {
    assetKitId: { not: null },
    checkedOutAt: { not: null },
    checkedInAt: null,
    booking: {
      ...(organizationId ? { organizationId } : {}),
      status: BookingStatus.OVERDUE,
      id: { not: currentBookingId },
    },
  };
}

export function normalizeBookingAssets<
  T extends { asset: Record<string, unknown>; quantity: number; id: string },
>(bookingAssets: T[]) {
  return bookingAssets.map((ba) => ({
    ...ba.asset,
    bookingQuantity: ba.quantity,
    bookingAssetId: ba.id,
  }));
}

export const CLOSED_BOOKING_STATUSES: BookingStatus[] = [
  BookingStatus.COMPLETE,
  BookingStatus.ARCHIVED,
  BookingStatus.CANCELLED,
];

export const IN_FLIGHT_BOOKING_STATUSES: BookingStatus[] = [
  BookingStatus.ONGOING,
  BookingStatus.OVERDUE,
];

export function assertBookingIsOpen({
  status,
  operation,
  bookingId,
}: {
  status: BookingStatus;
  operation: string;
  bookingId: Booking["id"];
}): void {
  if (CLOSED_BOOKING_STATUSES.includes(status)) {
    throw new ShelfError({
      cause: null,
      message: `You cannot ${operation} a booking that is ${status.toLowerCase()}. Completed, archived and cancelled bookings are closed records and can no longer be changed.`,
      additionalData: { bookingId, status },
      label,
      status: 400,
      shouldBeCaptured: false,
    });
  }
}

export function assertBookingIsApproved({
  status,
  approvedAt,
  requireBookingApproval,
  bookingId,
}: {
  status: BookingStatus;
  approvedAt: Date | null;
  requireBookingApproval: boolean;
  bookingId: Booking["id"];
}): void {
  if (
    isBookingPendingApproval({ status, approvedAt, requireBookingApproval })
  ) {
    throw new ShelfError({
      cause: null,
      title: "Approval required",
      message:
        "This booking request has not been approved yet. Approve the request first, then check it out. Only an owner, administrator or manager can approve it.",
      additionalData: { bookingId, status },
      label,
      status: 400,
      shouldBeCaptured: false,
    });
  }
}

export function assertBookingIsCheckinable({
  status,
  bookingId,
}: {
  status: BookingStatus;
  bookingId: Booking["id"];
}): void {
  if (!IN_FLIGHT_BOOKING_STATUSES.includes(status)) {
    throw new ShelfError({
      cause: null,
      message: `You cannot check in a booking that is ${status.toLowerCase()}. Only ongoing or overdue bookings — the ones whose assets are actually out — can be checked in.`,
      additionalData: { bookingId, status },
      label,
      status: 400,
      shouldBeCaptured: false,
    });
  }
}

type RawQueryClient = {
  $queryRaw<T = unknown>(
    query: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T>;
};

export async function lockBookingForStatusCheck(
  tx: RawQueryClient,
  bookingId: Booking["id"],
  organizationId: Booking["organizationId"]
): Promise<BookingStatus> {
  const rows = await tx.$queryRaw<{ status: BookingStatus }[]>`
    SELECT status FROM "Booking" WHERE id = ${bookingId} AND "organizationId" = ${organizationId} FOR UPDATE
  `;

  if (!rows || rows.length === 0) {
    throw new ShelfError({
      cause: null,
      message: "Booking not found",
      additionalData: { bookingId, organizationId },
      label,
      status: 404,
    });
  }

  return rows[0].status;
}

export async function touchBookingVersion(
  tx: {
    booking: {
      updateMany: (args: {
        where: { id: string; organizationId: string };
        data: { updatedAt: Date };
      }) => Promise<unknown>;
    };
  },
  { bookingId, organizationId }: { bookingId: string; organizationId: string }
): Promise<void> {
  await tx.booking.updateMany({
    where: { id: bookingId, organizationId },
    data: { updatedAt: new Date() },
  });
}
