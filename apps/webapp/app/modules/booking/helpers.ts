import { AssetStatus, AssetType, BookingStatus } from "@prisma/client";
import type { Prisma } from "@prisma/client";
import { addMinutes, isAfter, isBefore, subMinutes } from "date-fns";
import { ONE_DAY, ONE_HOUR } from "~/utils/constants";
import { getPrimaryLocation } from "../asset/utils";

type AssetWithKit = {
  id: string;
  title: string;
  status: string;
  kitId: string | null;
  kit: { name: string; location?: { name: string } | null } | null;
  category: { name: string } | null;
  location?: { name: string } | null;
  [key: string]: unknown;
};

export type GroupAndSortOptions<T> = {
  isCheckedOut?: (asset: T) => boolean;
};

type SortDescriptor = {
  name: string;
  category: string | null;
  location: string | null;
  checkedOut: boolean;
  isKit: boolean;
};

function compareSortDescriptors(
  a: SortDescriptor,
  b: SortDescriptor,
  orderBy: string,
  orderDirection: "asc" | "desc"
): number {
  const dirMul = orderDirection === "asc" ? 1 : -1;
  const compareText = (left: string, right: string) =>
    left.localeCompare(right, undefined, { sensitivity: "base" });
  const byName = () => compareText(a.name, b.name);

  switch (orderBy) {
    case "title":
      return dirMul * compareText(a.name, b.name);

    case "category": {
      if (!a.category && b.category) return 1;
      if (a.category && !b.category) return -1;
      if (!a.category && !b.category) return byName();
      return dirMul * compareText(a.category!, b.category!) || byName();
    }

    case "location": {
      if (!a.location && b.location) return 1;
      if (a.location && !b.location) return -1;
      if (!a.location && !b.location) return byName();
      return dirMul * compareText(a.location!, b.location!) || byName();
    }

    case "type": {
      const bucketA = a.isKit ? 0 : 1;
      const bucketB = b.isKit ? 0 : 1;
      const typeMul = orderDirection === "desc" ? 1 : -1;
      return typeMul * (bucketA - bucketB) || byName();
    }

    case "status":
    default: {
      const bucketA = a.checkedOut ? 1 : 0;
      const bucketB = b.checkedOut ? 1 : 0;
      const statusMul = orderDirection === "desc" ? 1 : -1;
      return statusMul * (bucketA - bucketB) || byName();
    }
  }
}

export function groupAndSortAssetsByKit<T extends AssetWithKit>(
  assets: T[],
  orderBy: string = "status",
  orderDirection: "asc" | "desc" = "desc",
  options: GroupAndSortOptions<T> = {}
): T[] {
  const isCheckedOut =
    options.isCheckedOut ?? ((asset: T) => asset.status === "CHECKED_OUT");

  const kitOrder: string[] = [];
  const kitGroups = new Map<string, T[]>();
  const individualAssets: T[] = [];

  for (const asset of assets) {
    if (asset.kitId && asset.kit) {
      if (!kitGroups.has(asset.kitId)) {
        kitGroups.set(asset.kitId, []);
        kitOrder.push(asset.kitId);
      }
      kitGroups.get(asset.kitId)!.push(asset);
    } else {
      individualAssets.push(asset);
    }
  }

  const assetDescriptor = (asset: T): SortDescriptor => ({
    name: asset.title,
    category: asset.category?.name ?? null,
    location: asset.location?.name ?? null,
    checkedOut: isCheckedOut(asset),
    isKit: false,
  });

  const compareAssets = (a: T, b: T) =>
    compareSortDescriptors(
      assetDescriptor(a),
      assetDescriptor(b),
      orderBy,
      orderDirection
    );

  for (const members of kitGroups.values()) {
    members.sort(compareAssets);
  }

  type Unit = { descriptor: SortDescriptor; members: T[] };
  const units: Unit[] = [];

  for (const kitId of kitOrder) {
    const members = kitGroups.get(kitId)!;
    const first = members[0];
    units.push({
      members,
      descriptor: {
        name: first.kit!.name,
        category: first.category?.name ?? null,
        location: first.kit!.location?.name ?? first.location?.name ?? null,
        checkedOut: members.every((m) => isCheckedOut(m)),
        isKit: true,
      },
    });
  }

  for (const asset of individualAssets) {
    units.push({ members: [asset], descriptor: assetDescriptor(asset) });
  }

  units.sort((a, b) =>
    compareSortDescriptors(a.descriptor, b.descriptor, orderBy, orderDirection)
  );

  const result: T[] = [];
  for (const unit of units) {
    result.push(...unit.members);
  }
  return result;
}

export function isBookingEarlyCheckout(from: Date): boolean {
  const now = new Date();
  const fromWithBuffer = subMinutes(from, 15);
  return isAfter(fromWithBuffer, now);
}

export function shouldPromptEarlyCheckout(
  status: BookingStatus,
  from: Date
): boolean {
  return status === BookingStatus.RESERVED && isBookingEarlyCheckout(from);
}

export function isReservationExpired(
  status: BookingStatus | string | null | undefined,
  to: Date | string | null | undefined
): boolean {
  if (status !== BookingStatus.RESERVED || !to) return false;
  const end = new Date(to);
  if (Number.isNaN(end.getTime())) return false;
  return isBefore(end, new Date());
}

type CheckoutEligibilityAsset = {
  id: string;
  status: AssetStatus;
  type?: AssetType;
};

export function isAssetCheckoutEligible(
  asset: CheckoutEligibilityAsset,
  checkedOutIds: Set<string>,
  returnedIds: Set<string>,
  remainingByAssetId?: Record<string, number>
): boolean {
  if (returnedIds.has(asset.id)) return false;
  if (asset.type === AssetType.QUANTITY_TRACKED) {
    if (remainingByAssetId && asset.id in remainingByAssetId) {
      return (remainingByAssetId[asset.id] ?? 0) > 0;
    }
    return (
      !checkedOutIds.has(asset.id) && asset.status !== AssetStatus.CHECKED_OUT
    );
  }
  if (asset.status === AssetStatus.IN_CUSTODY) return false;
  return (
    !checkedOutIds.has(asset.id) && asset.status !== AssetStatus.CHECKED_OUT
  );
}

export type CheckoutCandidate = {
  id: string;
  status: string;
  type?: string | null;
};

export type CheckoutEligibility = {
  isEligible: (asset: CheckoutCandidate) => boolean;
  isReturned: (asset: { id: string }) => boolean;
};

export function makeCheckoutEligibility({
  checkedOutAssetIds,
  partialCheckinDetails,
  remainingToCheckOutByAsset,
}: {
  checkedOutAssetIds: string[];
  partialCheckinDetails: Record<string, unknown>;
  remainingToCheckOutByAsset?: Record<string, number>;
}): CheckoutEligibility {
  const checkedOutIds = new Set(checkedOutAssetIds);
  const returnedIds = new Set(Object.keys(partialCheckinDetails));

  return {
    isEligible: (asset) =>
      isAssetCheckoutEligible(
        asset as CheckoutEligibilityAsset,
        checkedOutIds,
        returnedIds,
        remainingToCheckOutByAsset
      ),
    isReturned: (asset) => returnedIds.has(asset.id),
  };
}

export function describeCheckoutDisabled(
  selectedAssets: CheckoutCandidate[],
  eligibility: CheckoutEligibility
): { reason: string } | false {
  if (selectedAssets.length === 0) {
    return { reason: "Select one or more assets to check out." };
  }
  if (selectedAssets.some(eligibility.isEligible)) return false;

  if (selectedAssets.every(eligibility.isReturned)) {
    return {
      reason:
        "All selected items were already checked in for this booking and can't be checked out again.",
    };
  }
  if (
    selectedAssets.every(
      (asset) =>
        !eligibility.isReturned(asset) &&
        asset.status === AssetStatus.CHECKED_OUT
    )
  ) {
    return {
      reason:
        "All selected items are already checked out. Select items that are still booked.",
    };
  }
  return { reason: "None of the selected items can be checked out right now." };
}

export function countRemainingCheckoutAssets(
  bookingAssets: CheckoutEligibilityAsset[],
  checkedOutAssetIds: string[],
  checkedInAssetIds: string[],
  remainingByAssetId?: Record<string, number>
): number {
  const checkedOutIds = new Set(checkedOutAssetIds);
  const returnedIds = new Set(checkedInAssetIds);
  return bookingAssets.filter((asset) =>
    isAssetCheckoutEligible(
      asset,
      checkedOutIds,
      returnedIds,
      remainingByAssetId
    )
  ).length;
}

export function isBookingEarlyCheckin(to: Date) {
  const nowWithBuffer = addMinutes(new Date(), 15);
  return isBefore(nowWithBuffer, to);
}

export function formatBookingDuration(from: Date, to: Date): string {
  const start = new Date(from);
  const end = new Date(to);

  const durationMs = end.getTime() - start.getTime();

  const days = Math.floor(durationMs / ONE_DAY);
  const hours = Math.floor((durationMs % ONE_DAY) / ONE_HOUR);
  const minutes = Math.floor((durationMs % ONE_HOUR) / (1000 * 60));

  let durationStr = "";

  if (days > 0) {
    durationStr += `${days} 天`;
  }

  if (hours > 0) {
    durationStr += durationStr ? " · " : "";
    durationStr += `${hours} 小时`;
  }

  if (minutes > 0 || (days === 0 && hours === 0)) {
    durationStr += durationStr ? " · " : "";
    durationStr += `${minutes} 分钟`;
  }

  return durationStr;
}

export function isBookingArchivable({
  status,
  to,
}: {
  status: BookingStatus;
  to: Date | string | null;
}): boolean {
  if (status === BookingStatus.COMPLETE) {
    return true;
  }

  if (status === BookingStatus.RESERVED && to != null) {
    return isBefore(new Date(to), new Date());
  }

  return false;
}

export function outranksReservations(status: string): boolean {
  return status === BookingStatus.ONGOING || status === BookingStatus.OVERDUE;
}

export function hasAssetBookingConflicts(
  asset: {
    status: string;
    type?: string;
    bookingAssets?: { booking: { id: string; status: string } }[];
  },
  currentBookingId: string,
  options?: { ignoreReservedConflicts?: boolean }
): boolean {
  if (asset.type === AssetType.QUANTITY_TRACKED) return false;

  if (!asset.bookingAssets?.length) return false;

  const conflictingBookings = asset.bookingAssets
    .map((ba) => ba.booking)
    .filter((b) => b.id !== currentBookingId);

  if (conflictingBookings.length === 0) return false;

  const hasReservedConflict =
    !options?.ignoreReservedConflicts &&
    conflictingBookings.some((b) => b.status === BookingStatus.RESERVED);

  if (hasReservedConflict) return true;

  const hasOngoingConflict = conflictingBookings.some(
    (b) =>
      (b.status === BookingStatus.ONGOING ||
        b.status === BookingStatus.OVERDUE) &&
      asset.status === AssetStatus.CHECKED_OUT
  );

  return hasOngoingConflict;
}

export type KitBookingSlice = {
  booking: { id: string; status: string };
  checkedOutAt: Date | string | null;
  checkedInAt: Date | string | null;
};

export function hasKitBookingConflicts(
  slices: KitBookingSlice[],
  currentBookingId: string,
  options?: { ignoreReservedConflicts?: boolean }
): boolean {
  const otherSlices = slices.filter((s) => s.booking.id !== currentBookingId);

  const reservedElsewhere =
    !options?.ignoreReservedConflicts &&
    otherSlices.some((s) => s.booking.status === BookingStatus.RESERVED);
  if (reservedElsewhere) return true;

  return otherSlices.some(
    (s) =>
      (s.booking.status === BookingStatus.ONGOING ||
        s.booking.status === BookingStatus.OVERDUE) &&
      Boolean(s.checkedOutAt) &&
      !s.checkedInAt
  );
}

export function isAssetAlreadyBooked(
  asset: {
    status: string;
    type?: string;
    bookingAssets?: { booking: { id: string; status: string } }[];
  },
  currentBookingId: string
): boolean {
  return hasAssetBookingConflicts(asset, currentBookingId);
}

export type SearchableBookingAsset = {
  id: string;
  kitId: string | null;
  title: string;
  sequentialId?: string | null;
  category?: { name: string } | null;
  tags?: { name: string }[] | null;
  location?: { name: string } | null;
  qrCodes?: { id: string }[] | null;
  barcodes?: { value: string }[] | null;
  kit?: {
    name?: string | null;
    location?: { name: string } | null;
    category?: { name: string } | null;
  } | null;
};

function parseBookingSearchTerms(search: string): string[] {
  return search
    .toLowerCase()
    .trim()
    .split(",")
    .map((term) => term.trim())
    .filter(Boolean);
}

function assetMatchesBookingTerm(
  asset: SearchableBookingAsset,
  term: string
): boolean {
  const haystacks: (string | null | undefined)[] = [
    asset.title,
    asset.sequentialId,
    asset.category?.name,
    asset.location?.name,
    asset.kit?.name,
    asset.kit?.location?.name,
    asset.kit?.category?.name,
    ...(asset.tags?.map((tag) => tag.name) ?? []),
    ...(asset.qrCodes?.map((qr) => qr.id) ?? []),
    ...(asset.barcodes?.map((barcode) => barcode.value) ?? []),
  ];

  return haystacks.some(
    (value) => value != null && value.toLowerCase().includes(term)
  );
}

export function filterBookingAssets<T extends SearchableBookingAsset>(
  assets: T[],
  search: string | null | undefined
): T[] {
  const terms = search ? parseBookingSearchTerms(search) : [];
  if (terms.length === 0) {
    return assets;
  }

  const directMatches = assets.filter((asset) =>
    terms.some((term) => assetMatchesBookingTerm(asset, term))
  );

  const matchedKitIds = new Set(
    directMatches
      .map((asset) => asset.kitId)
      .filter((kitId): kitId is string => Boolean(kitId))
  );
  if (matchedKitIds.size === 0) {
    return directMatches;
  }

  const directIds = new Set(directMatches.map((asset) => asset.id));
  return assets.filter(
    (asset) =>
      directIds.has(asset.id) ||
      (asset.kitId != null && matchedKitIds.has(asset.kitId))
  );
}

export type PdfBookingAssetSlice = {
  id: string;
  assetKitId: string | null;
  sourceKitId: string | null;
  quantity: number;
  bookingAssetId: string;
};

type PdfRawAssetShape = {
  id: string;
  assetKits: Array<{
    id: string;
    kit: {
      id: string;
      name: string;
      location: { name: string } | null;
    } | null;
  }>;
  assetLocations?: Array<{ location?: { name: string } | null }>;
};

export type PdfSnapshotKit = {
  id: string;
  name: string;
  location: { name: string } | null;
};

type PdfSliceOverrides = {
  kitId: string | null;
  kit: {
    id: string;
    name: string;
    location: { name: string } | null;
  } | null;
  location: { name: string } | null;
  quantity: number;
  bookingAssetId: string;
  isRemovedFromKit: boolean;
};

export function buildPdfAssetRows<TRaw extends PdfRawAssetShape>(
  visibleSlices: PdfBookingAssetSlice[],
  rawAssetsById: Map<string, TRaw>,
  snapshotKitsById: Map<string, PdfSnapshotKit> = new Map()
): Array<TRaw & PdfSliceOverrides> {
  const rows: Array<TRaw & PdfSliceOverrides> = [];

  for (const slice of visibleSlices) {
    const raw = rawAssetsById.get(slice.id);
    if (!raw) {
      continue;
    }

    const liveKit = slice.assetKitId
      ? raw.assetKits.find((ak) => ak.id === slice.assetKitId)?.kit ?? null
      : null;
    const snapshotKit =
      !liveKit && slice.sourceKitId
        ? snapshotKitsById.get(slice.sourceKitId) ?? null
        : null;
    const sliceKit = liveKit ?? snapshotKit;

    const isRemovedFromKit =
      Boolean(snapshotKit) &&
      !raw.assetKits.some((ak) => ak.kit?.id === slice.sourceKitId);

    rows.push({
      ...raw,
      kitId: sliceKit?.id ?? null,
      kit: sliceKit
        ? { id: sliceKit.id, name: sliceKit.name, location: sliceKit.location }
        : null,
      location: getPrimaryLocation<{ name: string }>(raw),
      quantity: slice.quantity,
      bookingAssetId: slice.bookingAssetId,
      isRemovedFromKit,
    });
  }

  return rows;
}

type PdfSliceSourceAsset = {
  assetKits: Array<{
    id: string;
    kit: { id: string; name: string; location: { name: string } | null } | null;
  }>;
  assetLocations?: Array<{ location?: { name: string } | null }>;
};

type PdfBookingAssetSliceProjection = {
  kitId: string | null;
  assetKitId: string | null;
  sourceKitId: string | null;
  kit: { id: string; name: string; location: { name: string } | null } | null;
  location: { name: string } | null;
  quantity: number;
  bookingAssetId: string;
};

export function buildPdfBookingAssetSlices<TAsset extends PdfSliceSourceAsset>(
  bookingAssets: Array<{
    id: string;
    quantity: number;
    assetKitId: string | null;
    sourceKitId: string | null;
    asset: TAsset;
  }>
): Array<TAsset & PdfBookingAssetSliceProjection> {
  return bookingAssets.map((ba) => {
    const membership = ba.asset.assetKits.find((ak) => ak.id === ba.assetKitId);
    const kit = membership?.kit ?? null;
    return {
      ...ba.asset,
      kitId: kit?.id ?? ba.sourceKitId ?? null,
      assetKitId: ba.assetKitId,
      sourceKitId: ba.sourceKitId,
      kit,
      location: getPrimaryLocation<{ name: string }>(ba.asset),
      quantity: ba.quantity,
      bookingAssetId: ba.id,
    };
  });
}

export function buildAddToActiveBookingBlockerWhere({
  assetIds,
  organizationId,
}: {
  assetIds: string[];
  organizationId: string;
}): Prisma.AssetWhereInput {
  return {
    id: { in: assetIds },
    organizationId,
    status: AssetStatus.CHECKED_OUT,
    type: AssetType.INDIVIDUAL,
  };
}
