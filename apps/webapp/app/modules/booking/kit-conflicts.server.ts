import type { BookingStatus, Prisma } from "@prisma/client";
import { db, type ExtendedPrismaClient } from "~/database/db.server";
import { hasKitBookingConflicts, type KitBookingSlice } from "./helpers";
import {
  createBookingConflictConditions,
  stillOutOnOverdueKitSlice,
} from "./utils.server";

export type ConflictingKit = { id: string; name: string };

type KitSliceRow = {
  assetKitId: string | null;
  checkedOutAt: Date | null;
  checkedInAt: Date | null;
  booking: { id: string; status: BookingStatus };
};

export async function findConflictingKits(
  {
    kitIds,
    bookingId,
    from,
    to,
    organizationId,
    ignoreReservedConflicts = false,
  }: {
    kitIds: string[];
    bookingId: string;
    from: Date | string | null | undefined;
    to: Date | string | null | undefined;
    organizationId: string;
    ignoreReservedConflicts?: boolean;
  },
  client: Pick<ExtendedPrismaClient, "assetKit" | "bookingAsset">
): Promise<ConflictingKit[]> {
  if (kitIds.length === 0 || !from || !to) return [];

  const memberships = await client.assetKit.findMany({
    where: { kitId: { in: kitIds }, organizationId },
    select: MEMBERSHIP_SELECT,
  });
  if (memberships.length === 0) return [];

  const slices = await findKitSlicesInWindow(
    {
      assetKitId: { in: memberships.map((m) => m.id) },
      bookingId,
      from,
      to,
      organizationId,
    },
    client
  );

  return judgeKitHolds({
    memberships,
    slices,
    bookingId,
    ignoreReservedConflicts,
  });
}

export async function findKitsHeldByOtherBookings(
  {
    bookingId,
    from,
    to,
    organizationId,
  }: {
    bookingId: string;
    from: Date | string | null | undefined;
    to: Date | string | null | undefined;
    organizationId: string;
  },
  client: Pick<ExtendedPrismaClient, "assetKit" | "bookingAsset"> = db
): Promise<ConflictingKit[]> {
  if (!from || !to) return [];

  const slices = await findKitSlicesInWindow(
    { assetKitId: { not: null }, bookingId, from, to, organizationId },
    client
  );
  if (slices.length === 0) return [];

  const membershipIds = [
    ...new Set(
      slices
        .map((slice) => slice.assetKitId)
        .filter((id): id is string => Boolean(id))
    ),
  ];
  const memberships = await client.assetKit.findMany({
    where: { id: { in: membershipIds }, organizationId },
    select: MEMBERSHIP_SELECT,
  });

  return judgeKitHolds({ memberships, slices, bookingId });
}

const MEMBERSHIP_SELECT = {
  id: true,
  kitId: true,
  kit: { select: { name: true } },
} satisfies Prisma.AssetKitSelect;

type Membership = { id: string; kitId: string; kit: { name: string } };

async function findKitSlicesInWindow(
  {
    assetKitId,
    bookingId,
    from,
    to,
    organizationId,
  }: {
    assetKitId: Prisma.StringNullableFilter;
    bookingId: string;
    from: Date | string;
    to: Date | string;
    organizationId: string;
  },
  client: Pick<ExtendedPrismaClient, "bookingAsset">
): Promise<KitSliceRow[]> {
  const { where: windowWhere } = createBookingConflictConditions({
    currentBookingId: bookingId,
    fromDate: from,
    toDate: to,
  });

  const windowBookingWhere = windowWhere?.booking as
    | Prisma.BookingWhereInput
    | undefined;

  return (await client.bookingAsset.findMany({
    where: {
      assetKitId,
      OR: [
        { booking: { ...windowBookingWhere, organizationId } },
        stillOutOnOverdueKitSlice({
          currentBookingId: bookingId,
          organizationId,
        }),
      ],
    },
    select: {
      assetKitId: true,
      checkedOutAt: true,
      checkedInAt: true,
      booking: { select: { id: true, status: true } },
    },
  })) as unknown as KitSliceRow[];
}

function judgeKitHolds({
  memberships,
  slices,
  bookingId,
  ignoreReservedConflicts = false,
}: {
  memberships: Membership[];
  slices: KitSliceRow[];
  bookingId: string;
  ignoreReservedConflicts?: boolean;
}): ConflictingKit[] {
  const kitByMembershipId = new Map(
    memberships.map((m) => [m.id, { id: m.kitId, name: m.kit.name }])
  );

  const slicesByKitId = new Map<string, KitBookingSlice[]>();
  for (const slice of slices) {
    const kit = slice.assetKitId
      ? kitByMembershipId.get(slice.assetKitId)
      : undefined;
    if (!kit) continue;
    const group = slicesByKitId.get(kit.id) ?? [];
    group.push(slice);
    slicesByKitId.set(kit.id, group);
  }

  const conflicting: ConflictingKit[] = [];
  const named = new Set<string>();
  for (const { id, name } of kitByMembershipId.values()) {
    if (named.has(id)) continue;
    named.add(id);
    const kitSlices = slicesByKitId.get(id) ?? [];
    if (
      hasKitBookingConflicts(kitSlices, bookingId, { ignoreReservedConflicts })
    ) {
      conflicting.push({ id, name });
    }
  }
  return conflicting;
}
