import type {
  Asset,
  AssetIndexSettings,
  Barcode,
  Booking,
  Kit,
  Organization,
  Prisma,
  Qr,
  TeamMember,
  User,
  UserOrganization,
} from "@prisma/client";
import {
  AssetStatus,
  AssetType,
  BookingStatus,
  ErrorCorrection,
  KitStatus,
  NoteType,
} from "@prisma/client";
import type { ITXClientDenyList } from "@prisma/client/runtime/library";
import type { LoaderFunctionArgs } from "react-router";
import { extractStoragePath } from "~/components/assets/asset-image/utils";
import type { ExtendedPrismaClient } from "~/database/db.server";
import { db } from "~/database/db.server";
import { LONG_TRANSACTION_OPTIONS } from "~/database/transaction-options.server";
import { getSupabaseAdmin } from "~/integrations/supabase/client";
import { lockAssetsForArchiveGuard } from "~/modules/asset/archive-lock.server";
import { getPeakReservedUnitsByAsset } from "~/modules/asset/availability-primitives.server";
import {
  releaseUnattachedBarcodes,
  updateBarcodes,
  validateBarcodeUniqueness,
} from "~/modules/barcode/service.server";
import { normalizeBarcodeValue } from "~/modules/barcode/validation";
import { findKitsHeldByOtherBookings } from "~/modules/booking/kit-conflicts.server";
import {
  assertKitsCustodyAssignable,
  assertKitsHaveActiveAssets,
} from "~/modules/booking/kit-holds.server";
import { resolveSliceKitIds } from "~/modules/booking/slice-kit-attribution";
import { lockAssetsForKitMembership } from "~/modules/custody/service.server";
import { assetQtyMeta, formatUnitCount } from "~/utils/asset-quantity";
import { getClientHint } from "~/utils/client-hints";
import { ASSET_MAX_IMAGE_UPLOAD_SIZE } from "~/utils/constants";
import { updateCookieWithPerPage } from "~/utils/cookies.server";
import { resolveUserFormatPrefsById } from "~/utils/date-format.server";
import { dateTimeInUnix } from "~/utils/date-time-in-unix";
import {
  assertBulkDeleteConfirmed,
  assertDeleteConfirmedFor,
} from "~/utils/delete-confirmation.server";
import type { ErrorLabel } from "~/utils/error";
import {
  isLikeShelfError,
  isNotFoundError,
  maybeUniqueConstraintViolation,
  rethrowIfClientError,
  ShelfError,
  throwIfAssetQuantityOverAllocation,
  VALIDATION_ERROR,
} from "~/utils/error";
import { getRedirectUrlFromRequest } from "~/utils/http";
import { getCurrentSearchParams } from "~/utils/http.server";
import { id } from "~/utils/id/id.server";
import { ALL_SELECTED_KEY, getParamsValues } from "~/utils/list";
import { Logger } from "~/utils/logger";
import { stripMarkdocDelimiters } from "~/utils/markdoc-sanitize";
import {
  wrapCustodianForNote,
  wrapKitsWithDataForNote,
  wrapLinkForNote,
  wrapNameForNote,
  wrapUserLinkForNote,
} from "~/utils/markdoc-wrappers";
import { oneDayFromNow, threeDaysFromNow } from "~/utils/one-week-from-now";
import {
  assertAssetsAreNotArchived,
  assertAssetsBelongToOrg,
  assertCategoryBelongsToOrg,
  assertLocationBelongsToOrg,
  assertTeamMemberBelongsToOrg,
} from "~/utils/org-validation.server";
import type { RoleAccess } from "~/utils/permissions/role-access";
import { createSignedUrl, parseFileFormData } from "~/utils/storage.server";
import type { UserNameFields } from "~/utils/user";
import { resolveUserDisplayName } from "~/utils/user";
import type { MergeInclude } from "~/utils/utils";
import { computeKitClaimablePool } from "./picker-meta.server";
import type { UpdateKitPayload } from "./types";
import {
  GET_KIT_STATIC_INCLUDES,
  KIT_SELECT_FIELDS_FOR_LIST_ITEMS,
  KITS_INCLUDE_FIELDS,
} from "./types";
import {
  getKitAnAssetLeaves,
  getKitsWhereInput,
  isOwnKitImagePath,
} from "./utils.server";
import { recordEvent, recordEvents } from "../activity-event/service.server";
import type { ActivityEventInput } from "../activity-event/types";
import { resolveAssetIdsForBulkOperation } from "../asset/bulk-operations-helper.server";
import {
  releaseAssetsToAvailableUnlessCheckedOut,
  setCustodyDrivenAssetStatus,
} from "../asset/custody-status.server";
import type { LastAuditDateAccess } from "../asset/last-audit-date-access";
import type { BookableListScope } from "../asset/list-scope.server";
import { getAssetListWhereForSelectAll } from "../asset/list-where.server";
import type {
  MoveAssetKitUnitsArgs,
  MoveUnitsResult,
} from "../asset/move-units.types";
import type { CreateAssetFromContentImportPayload } from "../asset/types";
import { getPrimaryLocation } from "../asset/utils";
import {
  applyArchivedFilter,
  getKitLocationUpdateNoteContent,
} from "../asset/utils.server";
import type {
  AllowedCustodianFilterIds,
  ArchivedFilter,
} from "../asset/utils.server";
import { recordCheckoutSourceLocations } from "../booking/checkout-source-location.server";
import { PLANNING_BOOKING_STATUSES } from "../booking/constants";
import { lockBookingForStatusCheck } from "../booking/utils.server";
import {
  createSystemBookingNote,
  createSystemBookingNotes,
} from "../booking-note/service.server";
import { lockAssetForQuantityUpdate } from "../consumption-log/quantity-lock.server";
import { getPrimaryCustody, hasCustody } from "../custody/utils";
import {
  createAssetLocationMoveNotes,
  createSystemLocationNote,
} from "../location-note/service.server";
import {
  createBulkKitChangeNotes,
  createKitMoveNote,
  createNote,
} from "../note/service.server";
import { getQr } from "../qr/service.server";
import { scopeCustodianFilterIds } from "../team-member/service.server";
import { USER_NAME_SELECT } from "../user/fields";
import { getUserByID } from "../user/service.server";

const label: ErrorLabel = "Kit";

type KitLocationTxClient = Omit<ExtendedPrismaClient, ITXClientDenyList>;

type KitCustodyInheritTxClient = {
  asset: {
    findMany: (args: {
      where: { id: { in: string[] }; archivedAt: null };
      select: {
        id: true;
        type: true;
        quantity: true;
        custody: { select: { quantity: true } };
        assetKits: {
          where: { kitId: string };
          select: { quantity: true };
        };
      };
    }) => Promise<
      Array<{
        id: string;
        type: AssetType;
        quantity: number | null;
        custody: Array<{ quantity: number }>;
        assetKits: Array<{ quantity: number }>;
      }>
    >;
  };
};

export async function fetchAssetKitDetachmentImpact(
  tx: any,
  assetKitIds: string[]
): Promise<
  Array<{
    bookingAssetId: string;
    bookingId: string;
    bookingName: string;
    assetId: string;
    assetTitle: string;
    kitId: string;
    kitName: string;
  }>
> {
  if (assetKitIds.length === 0) return [];
  const [rows, assetKitRows] = await Promise.all([
    tx.bookingAsset.findMany({
      where: {
        assetKitId: { in: assetKitIds },
        booking: {
          status: { in: ["DRAFT", "RESERVED", "ONGOING", "OVERDUE"] },
        },
      },
      select: {
        id: true,
        bookingId: true,
        assetKitId: true,
        booking: { select: { name: true } },
        asset: { select: { id: true, title: true } },
      },
    }),
    tx.assetKit.findMany({
      where: { id: { in: assetKitIds } },
      select: { id: true, kitId: true, kit: { select: { name: true } } },
    }),
  ]);
  const akById = new Map<
    string,
    { id: string; kitId: string; kit: { name: string } }
  >(
    assetKitRows.map(
      (ak: { id: string; kitId: string; kit: { name: string } }) => [ak.id, ak]
    )
  );
  return rows.map(
    (r: {
      id: string;
      bookingId: string;
      assetKitId: string;
      booking: { name: string };
      asset: { id: string; title: string };
    }) => {
      const ak = akById.get(r.assetKitId);
      return {
        bookingAssetId: r.id,
        bookingId: r.bookingId,
        bookingName: r.booking.name,
        assetId: r.asset.id,
        assetTitle: r.asset.title,
        kitId: ak?.kitId ?? "",
        kitName: ak?.kit?.name ?? "",
      };
    }
  );
}

export type RemovedPlanningBookingSlice = {
  bookingAssetId: string;
  bookingId: string;
  bookingName: string;
  organizationId: string;
  assetId: string;
  assetTitle: string;
  assetType: AssetType;
  unitOfMeasure: string | null;
  quantity: number;
  kitId: string;
  kitName: string;
};

export async function removeKitSlicesFromPlanningBookings(
  tx: any,
  assetKitIds: string[],
  {
    actorUserId,
    organizationId,
    reason = "membership-removed",
  }: {
    actorUserId: string;
    organizationId: string;
    reason?: "membership-removed" | "kit-deleted" | "units-not-returned";
  }
): Promise<RemovedPlanningBookingSlice[]> {
  if (assetKitIds.length === 0) return [];

  const [rows, assetKitRows] = await Promise.all([
    tx.bookingAsset.findMany({
      where: {
        assetKitId: { in: assetKitIds },
        booking: {
          organizationId,
          status: { in: PLANNING_BOOKING_STATUSES },
        },
      },
      select: {
        id: true,
        bookingId: true,
        assetId: true,
        quantity: true,
        assetKitId: true,
        bookingModelRequestId: true,
        booking: {
          select: { id: true, name: true, organizationId: true, status: true },
        },
        asset: {
          select: {
            id: true,
            title: true,
            type: true,
            unitOfMeasure: true,
          },
        },
      },
    }),
    tx.assetKit.findMany({
      where: { id: { in: assetKitIds }, organizationId },
      select: { id: true, kitId: true, kit: { select: { name: true } } },
    }),
  ]);
  if (rows.length === 0) return [];

  const akById = new Map<
    string,
    { id: string; kitId: string; kit: { name: string } }
  >(
    assetKitRows.map(
      (ak: { id: string; kitId: string; kit: { name: string } }) => [ak.id, ak]
    )
  );

  const removed: RemovedPlanningBookingSlice[] = rows.map(
    (row: {
      id: string;
      bookingId: string;
      assetId: string;
      quantity: number;
      assetKitId: string;
      booking: { id: string; name: string; organizationId: string };
      asset: {
        id: string;
        title: string;
        type: AssetType;
        unitOfMeasure: string | null;
      };
    }) => {
      const ak = akById.get(row.assetKitId);
      return {
        bookingAssetId: row.id,
        bookingId: row.bookingId,
        bookingName: row.booking.name,
        organizationId: row.booking.organizationId,
        assetId: row.asset.id,
        assetTitle: row.asset.title,
        assetType: row.asset.type,
        unitOfMeasure: row.asset.unitOfMeasure,
        quantity: row.quantity,
        kitId: ak?.kitId ?? "",
        kitName: ak?.kit?.name ?? "",
      };
    }
  );

  await tx.bookingAsset.deleteMany({
    where: { id: { in: removed.map((r) => r.bookingAssetId) } },
  });

  type PerAsset = {
    bookingId: string;
    organizationId: string;
    assetId: string;
    assetType: AssetType;
    unitOfMeasure: string | null;
    quantity: number;
    kitIds: Set<string>;
  };
  const perAsset = new Map<string, PerAsset>();
  for (const row of rows as Array<{
    bookingId: string;
    quantity: number;
    assetKitId: string;
    booking: { organizationId: string };
    asset: {
      id: string;
      type: AssetType;
      unitOfMeasure: string | null;
    };
  }>) {
    const key = `${row.bookingId}::${row.asset.id}`;
    const kitId = akById.get(row.assetKitId)?.kitId;
    const existing = perAsset.get(key);
    if (existing) {
      existing.quantity += row.quantity;
      if (kitId) existing.kitIds.add(kitId);
      continue;
    }
    perAsset.set(key, {
      bookingId: row.bookingId,
      organizationId: row.booking.organizationId,
      assetId: row.asset.id,
      assetType: row.asset.type,
      unitOfMeasure: row.asset.unitOfMeasure,
      quantity: row.quantity,
      kitIds: new Set(kitId ? [kitId] : []),
    });
  }

  const removalsByRequest = new Map<
    string,
    { bookingId: string; count: number }
  >();
  for (const row of rows as Array<{
    bookingId: string;
    bookingModelRequestId: string | null;
  }>) {
    if (!row.bookingModelRequestId) continue;
    const existing = removalsByRequest.get(row.bookingModelRequestId);
    if (existing) {
      existing.count += 1;
      continue;
    }
    removalsByRequest.set(row.bookingModelRequestId, {
      bookingId: row.bookingId,
      count: 1,
    });
  }

  const modelRequestReopenEvents: ActivityEventInput[] = [];

  for (const [requestId, { bookingId, count }] of removalsByRequest) {
    const request = await tx.bookingModelRequest.findUnique({
      where: { id: requestId },
      select: {
        quantity: true,
        fulfilledQuantity: true,
        bookingId: true,
        fulfilledAt: true,
        assetModelId: true,
        assetModel: { select: { name: true } },
      },
    });
    if (!request || request.bookingId !== bookingId) continue;
    if (request.fulfilledQuantity === 0) continue;

    const nextFulfilled = Math.max(0, request.fulfilledQuantity - count);
    const reopened = nextFulfilled < request.quantity;

    await tx.bookingModelRequest.update({
      where: { id: requestId },
      data: {
        fulfilledQuantity: nextFulfilled,
        ...(reopened ? { fulfilledAt: null } : {}),
      },
    });

    if (request.fulfilledAt != null && reopened) {
      modelRequestReopenEvents.push({
        organizationId,
        actorUserId,
        action: "BOOKING_MODEL_REQUEST_CHANGED",
        entityType: "BOOKING",
        entityId: bookingId,
        bookingId,
        field: "fulfilledAt",
        fromValue: request.fulfilledAt.toISOString(),
        toValue: null,
        meta: {
          assetModelId: request.assetModelId,
          assetModelName: request.assetModel.name,
        },
      });
    }
  }

  await recordEvents(
    [...perAsset.values()].map((entry) => {
      const [onlyKitId] = entry.kitIds;
      return {
        organizationId: entry.organizationId,
        actorUserId,
        action: "BOOKING_ASSETS_REMOVED" as const,
        entityType: "BOOKING" as const,
        entityId: entry.bookingId,
        bookingId: entry.bookingId,
        assetId: entry.assetId,
        ...(entry.kitIds.size === 1 && onlyKitId ? { kitId: onlyKitId } : {}),
        meta: {
          viaKitRemoval: true,
          ...assetQtyMeta(
            { type: entry.assetType, unitOfMeasure: entry.unitOfMeasure },
            entry.quantity
          ),
        },
      };
    }),
    tx
  );

  await recordEvents(modelRequestReopenEvents, tx);

  const actor = await tx.user.findUnique({
    where: { id: actorUserId },
    select: { ...USER_NAME_SELECT },
  });
  const actorLink = wrapUserLinkForNote({
    ...(actor ?? { displayName: null }),
    id: actorUserId,
  });

  type Group = {
    bookingId: string;
    organizationId: string;
    kitId: string;
    kitName: string;
    assets: Array<{ id: string; title: string }>;
  };
  const groups = new Map<string, Group>();
  for (const row of removed) {
    const key = `${row.bookingId}::${row.kitId}`;
    const asset = { id: row.assetId, title: row.assetTitle };
    const existing = groups.get(key);
    if (existing) {
      existing.assets.push(asset);
    } else {
      groups.set(key, {
        bookingId: row.bookingId,
        organizationId: row.organizationId,
        kitId: row.kitId,
        kitName: row.kitName,
        assets: [asset],
      });
    }
  }

  const notesByOrg = new Map<
    string,
    Array<{ bookingId: string; content: string }>
  >();
  for (const group of groups.values()) {
    const assetLinks = group.assets.map((asset) =>
      wrapLinkForNote(
        `/assets/${asset.id}`,
        stripMarkdocDelimiters(asset.title)
      )
    );
    const subjects =
      assetLinks.length === 1
        ? assetLinks[0]
        : `**${assetLinks.length} assets** (${assetLinks.join(", ")})`;
    const verb = assetLinks.length === 1 ? "was" : "were";
    const pronoun = assetLinks.length === 1 ? "it" : "they";
    const safeKitName =
      reason === "kit-deleted" || !group.kitId
        ? wrapNameForNote(group.kitName)
        : wrapLinkForNote(
            `/kits/${group.kitId}`,
            stripMarkdocDelimiters(group.kitName)
          );
    const cause =
      reason === "kit-deleted"
        ? `${actorLink} deleted kit ${safeKitName}, so ${subjects} ${verb} removed from this booking`
        : reason === "units-not-returned"
        ? `${actorLink} checked in another booking where the last units of ${subjects} in kit ${safeKitName} were not returned, so ${pronoun} ${verb} removed from this booking`
        : `${actorLink} removed ${subjects} from kit ${safeKitName}, so ${pronoun} ${verb} also removed from this booking`;
    const content = `${cause}. Nothing has been checked out yet, so the booking follows the kit's contents.`;
    const bucket = notesByOrg.get(group.organizationId);
    if (bucket) {
      bucket.push({ bookingId: group.bookingId, content });
    } else {
      notesByOrg.set(group.organizationId, [
        { bookingId: group.bookingId, content },
      ]);
    }
  }
  for (const [organizationId, notes] of notesByOrg) {
    await createSystemBookingNotes({ notes, organizationId }, tx);
  }

  return removed;
}

const KIT_REMOVAL_NOTICE_BOOKING_STATUSES: BookingStatus[] = [
  BookingStatus.RESERVED,
  BookingStatus.ONGOING,
  BookingStatus.OVERDUE,
];

type BookingForRemovalImpact = { id: string; name: string };

export type AssetKitBookingImpact = {
  reserved: BookingForRemovalImpact[];
  checkedOut: BookingForRemovalImpact[];
};

export async function getBookingImpactForAssetKits({
  assetKitIds,
  organizationId,
}: {
  assetKitIds: string[];
  organizationId: string;
}): Promise<Record<string, AssetKitBookingImpact>> {
  if (assetKitIds.length === 0) return {};

  const rows = await db.bookingAsset.findMany({
    where: {
      assetKitId: { in: assetKitIds },
      booking: {
        status: { in: KIT_REMOVAL_NOTICE_BOOKING_STATUSES },
        organizationId,
      },
    },
    select: {
      assetKitId: true,
      booking: { select: { id: true, name: true, status: true } },
    },
  });

  const impact: Record<string, AssetKitBookingImpact> = {};
  for (const row of rows) {
    if (!row.assetKitId || !row.booking) continue;

    let bucket: BookingForRemovalImpact[];
    const groups = (impact[row.assetKitId] ??= {
      reserved: [],
      checkedOut: [],
    });
    if (row.booking.status === BookingStatus.RESERVED) {
      bucket = groups.reserved;
    } else if (
      row.booking.status === BookingStatus.ONGOING ||
      row.booking.status === BookingStatus.OVERDUE
    ) {
      bucket = groups.checkedOut;
    } else {
      continue;
    }

    if (bucket.some((booking) => booking.id === row.booking.id)) continue;
    bucket.push({ id: row.booking.id, name: row.booking.name });
  }

  for (const [assetKitId, groups] of Object.entries(impact)) {
    if (groups.reserved.length === 0 && groups.checkedOut.length === 0) {
      delete impact[assetKitId];
    }
  }
  return impact;
}

function mergeCheckoutMarkers(
  parts: Array<{
    checkedOutAt?: Date | null;
    checkedOutById?: string | null;
    checkedInAt?: Date | null;
    checkedInById?: string | null;
    checkedOutQuantity?: number;
  }>
) {
  const sentOut = parts.filter((part) => part.checkedOutAt);
  if (sentOut.length === 0) return {};

  const byTime = (at: (part: (typeof parts)[number]) => Date) =>
    [...sentOut].sort((a, b) => at(a).getTime() - at(b).getTime());
  const firstOut = byTime((part) => part.checkedOutAt!)[0];
  const stillOut = sentOut.some((part) => !part.checkedInAt);
  const lastIn = stillOut
    ? null
    : byTime((part) => part.checkedInAt!)[sentOut.length - 1];

  return {
    checkedOutQuantity: parts.reduce(
      (sum, part) => sum + (part.checkedOutQuantity ?? 0),
      0
    ),
    checkedOutAt: firstOut.checkedOutAt,
    checkedOutById: firstOut.checkedOutById ?? null,
    checkedInAt: lastIn?.checkedInAt ?? null,
    checkedInById: lastIn?.checkedInById ?? null,
  };
}

export async function mergeStandaloneCollisionsForKitDetachment(
  tx: any,
  assetKitIds: string[]
): Promise<void> {
  if (assetKitIds.length === 0) return;
  const collisionRowSelect = {
    id: true,
    bookingId: true,
    assetId: true,
    quantity: true,
    bookingModelRequestId: true,
    checkedOutAt: true,
    checkedOutById: true,
    checkedInAt: true,
    checkedInById: true,
    checkedOutQuantity: true,
  };
  type CollisionRow = {
    id: string;
    bookingId: string;
    assetId: string;
    quantity: number;
    bookingModelRequestId: string | null;
    checkedOutAt?: Date | null;
    checkedOutById?: string | null;
    checkedInAt?: Date | null;
    checkedInById?: string | null;
    checkedOutQuantity?: number;
  };

  const kitDrivenRows: CollisionRow[] = await tx.bookingAsset.findMany({
    where: { assetKitId: { in: assetKitIds } },
    select: collisionRowSelect,
  });
  if (kitDrivenRows.length === 0) return;

  const standaloneMatches: CollisionRow[] = await tx.bookingAsset.findMany({
    where: {
      assetKitId: null,
      OR: kitDrivenRows.map((r) => ({
        bookingId: r.bookingId,
        assetId: r.assetId,
      })),
    },
    select: collisionRowSelect,
  });
  if (standaloneMatches.length === 0) return;

  const standaloneByPair = new Map<string, (typeof standaloneMatches)[number]>(
    standaloneMatches.map((s) => [`${s.bookingId}::${s.assetId}`, s])
  );

  const mergedQtyByStandaloneId = new Map<string, number>();
  const adoptedRequestIdByStandaloneId = new Map<string, string>();
  const requestIdsToDecrement: string[] = [];
  const kitDrivenIdsToDelete: string[] = [];
  const partsByStandaloneId = new Map<string, CollisionRow[]>();
  for (const kdr of kitDrivenRows) {
    const standalone = standaloneByPair.get(`${kdr.bookingId}::${kdr.assetId}`);
    if (!standalone) continue;
    partsByStandaloneId.set(standalone.id, [
      ...(partsByStandaloneId.get(standalone.id) ?? [standalone]),
      kdr,
    ]);
    mergedQtyByStandaloneId.set(
      standalone.id,
      (mergedQtyByStandaloneId.get(standalone.id) ?? standalone.quantity) +
        kdr.quantity
    );
    if (kdr.bookingModelRequestId) {
      if (
        !standalone.bookingModelRequestId &&
        !adoptedRequestIdByStandaloneId.has(standalone.id)
      ) {
        adoptedRequestIdByStandaloneId.set(
          standalone.id,
          kdr.bookingModelRequestId
        );
      } else {
        requestIdsToDecrement.push(kdr.bookingModelRequestId);
      }
    }
    kitDrivenIdsToDelete.push(kdr.id);
  }

  const survivorIdByMergedId = new Map<string, string>();
  for (const [standaloneId, quantity] of mergedQtyByStandaloneId) {
    const adoptedRequestId = adoptedRequestIdByStandaloneId.get(standaloneId);
    const parts = partsByStandaloneId.get(standaloneId) ?? [];
    const mergedAway = parts.slice(1);
    for (const part of mergedAway) {
      survivorIdByMergedId.set(part.id, standaloneId);
    }
    await tx.bookingAsset.update({
      where: { id: standaloneId },
      data: {
        quantity,
        ...(adoptedRequestId
          ? { bookingModelRequestId: adoptedRequestId }
          : {}),
        ...mergeCheckoutMarkers(parts),
      },
    });
    await tx.consumptionLog.updateMany({
      where: { bookingAssetId: { in: mergedAway.map((part) => part.id) } },
      data: { bookingAssetId: standaloneId },
    });
  }

  const mergedAwayIds = [...survivorIdByMergedId.keys()];
  if (mergedAwayIds.length > 0) {
    const sessions: Array<{ id: string; bookingAssetIds: string[] }> =
      await tx.partialBookingCheckout.findMany({
        where: {
          bookingId: {
            in: [
              ...new Set(
                kitDrivenRows
                  .filter((row) => survivorIdByMergedId.has(row.id))
                  .map((row) => row.bookingId)
              ),
            ],
          },
          bookingAssetIds: { hasSome: mergedAwayIds },
        },
        select: { id: true, bookingAssetIds: true },
      });
    for (const session of sessions) {
      await tx.partialBookingCheckout.update({
        where: { id: session.id },
        data: {
          bookingAssetIds: session.bookingAssetIds.map(
            (sliceId) => survivorIdByMergedId.get(sliceId) ?? sliceId
          ),
        },
      });
    }
  }

  if (kitDrivenIdsToDelete.length > 0) {
    await tx.bookingAsset.deleteMany({
      where: { id: { in: kitDrivenIdsToDelete } },
    });
  }

  const decrementByRequestId = new Map<string, number>();
  for (const requestId of requestIdsToDecrement) {
    decrementByRequestId.set(
      requestId,
      (decrementByRequestId.get(requestId) ?? 0) + 1
    );
  }
  for (const [requestId, decrementBy] of decrementByRequestId) {
    const request = await tx.bookingModelRequest.findUnique({
      where: { id: requestId },
      select: { quantity: true, fulfilledQuantity: true },
    });
    if (!request || request.fulfilledQuantity === 0) continue;

    const nextFulfilled = Math.max(0, request.fulfilledQuantity - decrementBy);
    await tx.bookingModelRequest.update({
      where: { id: requestId },
      data: {
        fulfilledQuantity: nextFulfilled,
        ...(nextFulfilled < request.quantity ? { fulfilledAt: null } : {}),
      },
    });
  }
}

export async function preserveKitDrivenPlacements(
  tx: KitLocationTxClient,
  assetKitIds: string[]
): Promise<void> {
  if (assetKitIds.length === 0) return;

  const kitDrivenRows = await tx.assetLocation.findMany({
    where: {
      assetKitId: { in: assetKitIds },
      asset: { type: { not: AssetType.QUANTITY_TRACKED } },
    },
    select: { id: true, assetId: true },
  });
  if (kitDrivenRows.length === 0) return;

  const placedAssetIds = new Set(
    (
      await tx.assetLocation.findMany({
        where: {
          assetKitId: null,
          assetId: {
            in: [...new Set(kitDrivenRows.map((row) => row.assetId))],
          },
        },
        select: { assetId: true },
      })
    ).map((row) => row.assetId)
  );

  for (const row of kitDrivenRows) {
    if (placedAssetIds.has(row.assetId)) {
      await tx.assetLocation.delete({ where: { id: row.id } });
      continue;
    }

    await tx.assetLocation.update({
      where: { id: row.id },
      data: { assetKitId: null },
    });
    placedAssetIds.add(row.assetId);
  }
}

export async function emitAssetKitDetachmentNotes({
  impact,
  actor,
  organizationId,
}: {
  impact: Awaited<ReturnType<typeof fetchAssetKitDetachmentImpact>>;
  actor: UserNameFields & { id: string };
  organizationId: string;
}) {
  if (impact.length === 0) return;
  const actorLink = wrapUserLinkForNote(actor);
  type Group = {
    bookingId: string;
    kitId: string;
    kitName: string;
    assets: Array<{ id: string; title: string }>;
  };
  const groups = new Map<string, Group>();
  for (const row of impact) {
    const key = `${row.bookingId}::${row.kitId}`;
    const asset = { id: row.assetId, title: row.assetTitle };
    const existing = groups.get(key);
    if (existing) {
      existing.assets.push(asset);
    } else {
      groups.set(key, {
        bookingId: row.bookingId,
        kitId: row.kitId,
        kitName: row.kitName,
        assets: [asset],
      });
    }
  }
  for (const group of groups.values()) {
    const assetLinks = group.assets.map((asset) =>
      wrapLinkForNote(
        `/assets/${asset.id}`,
        stripMarkdocDelimiters(asset.title)
      )
    );
    const subjects =
      assetLinks.length === 1
        ? assetLinks[0]
        : `**${assetLinks.length} assets** (${assetLinks.join(", ")})`;
    const kitDisplay = group.kitId
      ? wrapLinkForNote(
          `/kits/${group.kitId}`,
          stripMarkdocDelimiters(group.kitName)
        )
      : wrapNameForNote(group.kitName);
    await createSystemBookingNote({
      bookingId: group.bookingId,
      organizationId,
      content: `${actorLink} removed ${subjects} from kit ${kitDisplay}. The kit's booked slice has been converted to a standalone reservation in this booking.`,
    });
  }
}

async function recordPlanningKitSliceCaps(
  tx: any,
  {
    capped,
    organizationId,
    actorUserId,
    checkinBookingId,
  }: {
    capped: Array<{
      bookingId: string;
      membership: {
        assetId: string;
        kitId: string;
        kit: { name: string };
        asset: { title: string; type: AssetType; unitOfMeasure: string | null };
      };
      removed: number;
      remaining: number;
    }>;
    organizationId: string;
    actorUserId: string;
    checkinBookingId: string;
  }
): Promise<void> {
  await recordEvents(
    capped.map(({ bookingId, membership, removed }) => ({
      organizationId,
      actorUserId,
      action: "BOOKING_ASSETS_REMOVED" as const,
      entityType: "BOOKING" as const,
      entityId: bookingId,
      bookingId,
      assetId: membership.assetId,
      kitId: membership.kitId,
      meta: {
        viaKitRemoval: true,
        ...assetQtyMeta(membership.asset, removed),
      },
    })),
    tx
  );

  const actor = await tx.user.findUnique({
    where: { id: actorUserId },
    select: { ...USER_NAME_SELECT },
  });
  const actorLink = wrapUserLinkForNote({
    ...(actor ?? { displayName: null }),
    id: actorUserId,
  });
  const checkinLink = wrapLinkForNote(
    `/bookings/${checkinBookingId}`,
    "another booking"
  );

  const cappedByBookingId = new Map<string, typeof capped>();
  for (const entry of capped) {
    const bucket = cappedByBookingId.get(entry.bookingId);
    if (bucket) {
      bucket.push(entry);
    } else {
      cappedByBookingId.set(entry.bookingId, [entry]);
    }
  }

  await createSystemBookingNotes(
    {
      organizationId,
      notes: [...cappedByBookingId].map(([bookingId, entries]) => {
        const described = entries.map(({ membership, removed, remaining }) => {
          const unitCount = (units: number) =>
            formatUnitCount(membership.asset, units) ?? String(units);
          return {
            title: wrapLinkForNote(
              `/assets/${membership.assetId}`,
              stripMarkdocDelimiters(membership.asset.title)
            ),
            kitName: wrapLinkForNote(
              `/kits/${membership.kitId}`,
              stripMarkdocDelimiters(membership.kit.name)
            ),
            removed: unitCount(removed),
            remaining: unitCount(remaining),
          };
        });
        const cause =
          described.length === 1
            ? `where **${described[0].removed}** of ${described[0].title} in kit ${described[0].kitName} were not returned, so this booking now holds **${described[0].remaining}** of it`
            : `where kit units were not returned, so this booking now holds less of ${described
                .map(
                  (item) =>
                    `${item.title} in kit ${item.kitName} (**${item.removed}** fewer, **${item.remaining}** left)`
                )
                .join(", ")}`;
        return {
          bookingId,
          content: `${actorLink} checked in ${checkinLink} ${cause}. Nothing has been checked out yet, so the booking follows the kit's contents.`,
        };
      }),
    },
    tx
  );
}

export type EmptiedKitMembership = {
  assetId: string;
  assetTitle: string;
  assetType: AssetType;
  unitOfMeasure: string | null;
  kitId: string;
  kitName: string;
  quantity: number;
};

export type ShrunkKitMembership = EmptiedKitMembership & {
  remainingInKit: number;
};

export type DestroyedKitUnitsResult = {
  emptiedMemberships: EmptiedKitMembership[];
  shrunkMemberships: ShrunkKitMembership[];
  detachmentImpact: Awaited<ReturnType<typeof fetchAssetKitDetachmentImpact>>;
};

export async function removeDestroyedUnitsFromKits(
  tx: any,
  {
    destroyedUnitsByAssetKitId,
    organizationId,
    actorUserId,
    bookingId,
  }: {
    destroyedUnitsByAssetKitId: Map<string, number>;
    organizationId: string;
    actorUserId: string;
    bookingId: string;
  }
): Promise<DestroyedKitUnitsResult> {
  const result: DestroyedKitUnitsResult = {
    emptiedMemberships: [],
    shrunkMemberships: [],
    detachmentImpact: [],
  };

  const assetKitIds = [...destroyedUnitsByAssetKitId]
    .filter(([, units]) => units > 0)
    .map(([assetKitId]) => assetKitId);
  if (assetKitIds.length === 0) return result;

  await tx.$queryRaw`
    SELECT id FROM "AssetKit"
    WHERE id = ANY(${assetKitIds}::text[]) AND "organizationId" = ${organizationId}
    ORDER BY id
    FOR UPDATE
  `;

  type Membership = {
    id: string;
    assetId: string;
    kitId: string;
    quantity: number;
    kit: { name: string };
    asset: {
      title: string;
      type: AssetType;
      unitOfMeasure: string | null;
      quantity: number | null;
    };
  };
  const memberships: Membership[] = await tx.assetKit.findMany({
    where: { id: { in: assetKitIds }, organizationId },
    select: {
      id: true,
      assetId: true,
      kitId: true,
      quantity: true,
      kit: { select: { name: true } },
      asset: {
        select: {
          title: true,
          type: true,
          unitOfMeasure: true,
          quantity: true,
        },
      },
    },
  });
  if (memberships.length === 0) return result;

  const describeMembership = (membership: Membership) => ({
    assetId: membership.assetId,
    assetTitle: membership.asset.title,
    assetType: membership.asset.type,
    unitOfMeasure: membership.asset.unitOfMeasure,
    kitId: membership.kitId,
    kitName: membership.kit.name,
  });

  const unitsTaken = (membership: Membership) =>
    Math.min(
      destroyedUnitsByAssetKitId.get(membership.id) ?? 0,
      membership.quantity
    );

  const kitSums: Array<{
    assetId: string;
    _sum: { quantity: number | null };
  }> = await tx.assetKit.groupBy({
    by: ["assetId"],
    where: {
      assetId: { in: [...new Set(memberships.map((m) => m.assetId))] },
      organizationId,
    },
    _sum: { quantity: true },
  });
  const kitSumByAssetId = new Map(
    kitSums.map((row) => [row.assetId, row._sum.quantity ?? 0])
  );
  const takenByAssetId = new Map<string, number>();
  for (const membership of memberships) {
    takenByAssetId.set(
      membership.assetId,
      (takenByAssetId.get(membership.assetId) ?? 0) + unitsTaken(membership)
    );
  }

  const driftedAssetIds = new Set<string>();
  for (const membership of memberships) {
    if (driftedAssetIds.has(membership.assetId)) continue;
    const kitUnitsAfter =
      (kitSumByAssetId.get(membership.assetId) ?? 0) -
      (takenByAssetId.get(membership.assetId) ?? 0);
    const stockAfter = membership.asset.quantity ?? 0;
    if (kitUnitsAfter > stockAfter) {
      driftedAssetIds.add(membership.assetId);
      Logger.error(
        new ShelfError({
          cause: null,
          message:
            "Check-in destroyed units out of a kit, but the asset's kits still hold more units than it has left. Its kits were not shrunk.",
          additionalData: {
            assetId: membership.assetId,
            bookingId,
            kitUnitsAfter,
            stockAfter,
          },
          label,
        })
      );
    }
  }

  const kitPlacedAssetIds = new Set<string>(
    (
      (await tx.assetLocation.findMany({
        where: {
          assetKitId: {
            in: memberships
              .filter((membership) => !driftedAssetIds.has(membership.assetId))
              .map((membership) => membership.id),
          },
        },
        select: { assetId: true },
      })) as Array<{ assetId: string }>
    ).map((row) => row.assetId)
  );
  if (kitPlacedAssetIds.size > 0) {
    const manualSums: Array<{
      assetId: string;
      _sum: { quantity: number | null };
    }> = await tx.assetLocation.groupBy({
      by: ["assetId"],
      where: { assetId: { in: [...kitPlacedAssetIds] }, assetKitId: null },
      _sum: { quantity: true },
    });
    const stockByAssetId = new Map(
      memberships.map((membership) => [
        membership.assetId,
        membership.asset.quantity ?? 0,
      ])
    );
    for (const row of manualSums) {
      const placedByHand = row._sum.quantity ?? 0;
      const stockAfter = stockByAssetId.get(row.assetId) ?? 0;
      if (placedByHand <= stockAfter) continue;
      driftedAssetIds.add(row.assetId);
      Logger.error(
        new ShelfError({
          cause: null,
          message:
            "Check-in destroyed units out of a kit, but the asset's hand-placed units exceed its stock, so the kit's location could not be updated. Its kits were not shrunk.",
          additionalData: {
            assetId: row.assetId,
            bookingId,
            placedByHand,
            stockAfter,
          },
          label,
        })
      );
    }
  }

  const emptied: Membership[] = [];
  const capped: Array<{
    bookingId: string;
    membership: Membership;
    removed: number;
    remaining: number;
  }> = [];
  const shrunk: Array<{ membership: Membership; taken: number }> = [];
  for (const membership of memberships) {
    if (driftedAssetIds.has(membership.assetId)) continue;
    const taken = unitsTaken(membership);
    if (taken <= 0) continue;

    if (membership.quantity - taken === 0) {
      emptied.push(membership);
    } else {
      shrunk.push({ membership, taken });
    }
  }

  for (const { membership, taken } of shrunk) {
    const remaining = membership.quantity - taken;
    await tx.assetKit.update({
      where: { id: membership.id },
      data: { quantity: remaining },
    });
    await tx.assetLocation.updateMany({
      where: { assetKitId: membership.id },
      data: { quantity: remaining },
    });
  }

  if (shrunk.length > 0) {
    const remainingByAssetKitId = new Map(
      shrunk.map(({ membership, taken }) => [
        membership.id,
        { membership, remaining: membership.quantity - taken },
      ])
    );
    const planningSlices: Array<{
      id: string;
      bookingId: string;
      assetKitId: string;
      quantity: number;
    }> = await tx.bookingAsset.findMany({
      where: {
        OR: [...remainingByAssetKitId].map(([assetKitId, { remaining }]) => ({
          assetKitId,
          quantity: { gt: remaining },
        })),
        booking: { organizationId, status: { in: PLANNING_BOOKING_STATUSES } },
      },
      select: { id: true, bookingId: true, assetKitId: true, quantity: true },
    });
    const sliceIdsByRemaining = new Map<number, string[]>();
    for (const slice of planningSlices) {
      const entry = remainingByAssetKitId.get(slice.assetKitId);
      if (!entry) continue;
      capped.push({
        bookingId: slice.bookingId,
        membership: entry.membership,
        removed: slice.quantity - entry.remaining,
        remaining: entry.remaining,
      });
      sliceIdsByRemaining.set(entry.remaining, [
        ...(sliceIdsByRemaining.get(entry.remaining) ?? []),
        slice.id,
      ]);
    }
    for (const [remaining, sliceIds] of sliceIdsByRemaining) {
      await tx.bookingAsset.updateMany({
        where: { id: { in: sliceIds } },
        data: { quantity: remaining },
      });
    }

    await recordEvents(
      shrunk.map(({ membership, taken }) => ({
        organizationId,
        actorUserId,
        action: "ASSET_KIT_CHANGED" as const,
        entityType: "ASSET" as const,
        entityId: membership.assetId,
        assetId: membership.assetId,
        kitId: membership.kitId,
        bookingId,
        field: "kitId",
        fromValue: membership.kitId,
        toValue: null,
        meta: {
          ...assetQtyMeta(membership.asset, taken),
          remainingInKit: membership.quantity - taken,
        },
      })),
      tx
    );
    result.shrunkMemberships = shrunk.map(({ membership, taken }) => ({
      ...describeMembership(membership),
      quantity: taken,
      remainingInKit: membership.quantity - taken,
    }));
  }

  if (capped.length > 0) {
    await recordPlanningKitSliceCaps(tx, {
      capped,
      organizationId,
      actorUserId,
      checkinBookingId: bookingId,
    });
  }

  if (emptied.length === 0) return result;

  const emptiedIds = emptied.map((membership) => membership.id);
  await removeKitSlicesFromPlanningBookings(tx, emptiedIds, {
    actorUserId,
    organizationId,
    reason: "units-not-returned",
  });
  result.detachmentImpact = await fetchAssetKitDetachmentImpact(tx, emptiedIds);
  await mergeStandaloneCollisionsForKitDetachment(tx, emptiedIds);
  await preserveKitDrivenPlacements(tx, emptiedIds);
  await tx.assetKit.deleteMany({
    where: { id: { in: emptiedIds }, organizationId },
  });

  await recordEvents(
    emptied.map((membership) => ({
      organizationId,
      actorUserId,
      action: "ASSET_KIT_CHANGED" as const,
      entityType: "ASSET" as const,
      entityId: membership.assetId,
      assetId: membership.assetId,
      kitId: membership.kitId,
      bookingId,
      field: "kitId",
      fromValue: membership.kitId,
      toValue: null,
      meta: { ...assetQtyMeta(membership.asset, membership.quantity) },
    })),
    tx
  );

  result.emptiedMemberships = emptied.map((membership) => ({
    ...describeMembership(membership),
    quantity: membership.quantity,
  }));
  return result;
}

export async function buildKitCustodyInheritData({
  tx,
  kitId,
  kitCustodyId,
  teamMemberId,
  assetIds,
}: {
  tx: KitCustodyInheritTxClient;
  kitId: string;
  kitCustodyId: string;
  teamMemberId: string;
  assetIds: string[];
}): Promise<Prisma.CustodyCreateManyInput[]> {
  if (assetIds.length === 0) return [];

  const assets = await tx.asset.findMany({
    where: { id: { in: assetIds }, archivedAt: null },
    select: {
      id: true,
      type: true,
      quantity: true,
      custody: { select: { quantity: true } },
      assetKits: {
        where: { kitId },
        select: { quantity: true },
      },
    },
  });

  const rows: Prisma.CustodyCreateManyInput[] = [];
  for (const asset of assets) {
    if (asset.type !== AssetType.QUANTITY_TRACKED) {
      rows.push({
        teamMemberId,
        assetId: asset.id,
        kitCustodyId,
        quantity: 1,
      });
      continue;
    }

    const kitSlice = asset.assetKits?.[0]?.quantity ?? 0;
    if (kitSlice <= 0) continue;

    const preExistingCustody = asset.custody.reduce(
      (sum, row) => sum + (row.quantity ?? 0),
      0
    );
    const availableCeiling = (asset.quantity ?? 0) - preExistingCustody;
    const quantity = Math.max(0, Math.min(kitSlice, availableCeiling));
    if (quantity <= 0) continue;

    rows.push({
      teamMemberId,
      assetId: asset.id,
      kitCustodyId,
      quantity,
    });
  }
  return rows;
}

export async function createKit({
  name,
  description,
  createdById,
  organizationId,
  qrId,
  categoryId,
  locationId,
  barcodes,
}: Pick<
  Kit,
  | "name"
  | "description"
  | "createdById"
  | "organizationId"
  | "categoryId"
  | "locationId"
> & {
  qrId?: Qr["id"];
  barcodes?: Pick<Barcode, "type" | "value">[];
}) {
  try {
    const user = {
      connect: {
        id: createdById,
      },
    };

    const organization = {
      connect: {
        id: organizationId as string,
      },
    };

    const qr = qrId ? await getQr({ id: qrId }) : null;
    const qrCodes =
      qr &&
      qr.organizationId === organizationId &&
      qr.assetId === null &&
      qr.kitId === null
        ? { connect: { id: qrId } }
        : {
            create: [
              {
                id: id(),
                version: 0,
                errorCorrection: ErrorCorrection["L"],
                user,
                organization,
              },
            ],
          };

    if (categoryId) {
      await assertCategoryBelongsToOrg({ categoryId, organizationId });
    }

    const data: Prisma.KitCreateInput = {
      name,
      description,
      createdBy: user,
      organization,
      qrCodes,
      category: categoryId ? { connect: { id: categoryId } } : undefined,
    };

    const barcodesToAdd = (barcodes ?? []).filter(
      (barcode) => !!barcode.value && !!barcode.type
    );

    if (barcodesToAdd.length > 0) {
      Object.assign(data, {
        barcodes: {
          create: barcodesToAdd.map(({ type, value }) => ({
            type,
            value: normalizeBarcodeValue(type, value),
            organizationId,
          })),
        },
      });
    }

    if (locationId) {
      await assertLocationBelongsToOrg({ locationId, organizationId });
      data.location = { connect: { id: locationId } };
    }

    const kit = await db.$transaction(async (tx) => {
      if (barcodesToAdd.length > 0) {
        await releaseUnattachedBarcodes(tx, {
          barcodes: barcodesToAdd,
          organizationId,
        });
      }

      const created = await tx.kit.create({ data });

      await recordEvent(
        {
          organizationId,
          actorUserId: createdById,
          action: "KIT_CREATED",
          entityType: "KIT",
          entityId: created.id,
          kitId: created.id,
        },
        tx
      );

      return created;
    });

    return kit;
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === "P2002") {
      const prismaError = cause as any;
      const target = prismaError.meta?.target;

      if (
        target &&
        target.includes("value") &&
        barcodes &&
        barcodes.length > 0
      ) {
        const barcodesToAdd = barcodes.filter(
          (barcode) => !!barcode.value && !!barcode.type
        );
        if (barcodesToAdd.length > 0) {
          await validateBarcodeUniqueness(barcodesToAdd, organizationId);
        }
      }
    }

    throw maybeUniqueConstraintViolation(cause, "Kit", {
      additionalData: { userId: createdById, organizationId },
    });
  }
}

export async function updateKit({
  id,
  name,
  description,
  image,
  imageExpiration,
  status,
  createdById,
  organizationId,
  categoryId,
  barcodes,
  locationId,
}: UpdateKitPayload) {
  try {
    const data: Prisma.KitUpdateInput = {
      name,
      description,
      image,
      imageExpiration,
      status,
    };

    if (categoryId === "uncategorized") {
      Object.assign(data, {
        category: {
          disconnect: true,
        },
      });
    }

    if (categoryId && categoryId !== "uncategorized") {
      await assertCategoryBelongsToOrg({ categoryId, organizationId });
      Object.assign(data, {
        category: {
          connect: {
            id: categoryId,
          },
        },
      });
    }

    if (locationId) {
      throw new ShelfError({
        cause: null,
        message:
          "A kit's location cannot be changed through updateKit — call updateKitLocation so the kit's assets move with it.",
        label,
        additionalData: { kitId: id, locationId, organizationId },
      });
    }

    const kit = await db.kit.update({
      where: { id, organizationId },
      data,
    });

    if (barcodes !== undefined) {
      await updateBarcodes({
        barcodes,
        kitId: id,
        organizationId,
        userId: createdById,
      });
    }

    await recordEvent({
      organizationId,
      actorUserId: createdById,
      action: "KIT_UPDATED",
      entityType: "KIT",
      entityId: kit.id,
      kitId: kit.id,
    });

    return kit;
  } catch (cause) {
    if (
      cause instanceof ShelfError &&
      cause.additionalData?.[VALIDATION_ERROR]
    ) {
      throw cause;
    }

    throw maybeUniqueConstraintViolation(cause, "Kit", {
      additionalData: { userId: createdById, id },
    });
  }
}

export async function updateKitImage({
  request,
  kitId,
  userId,
  organizationId,
}: {
  request: Request;
  kitId: string;
  userId: string;
  organizationId: Kit["organizationId"];
}) {
  try {
    const fileData = await parseFileFormData({
      request,
      bucketName: "kits",
      newFileName: `${userId}/${kitId}/image-${dateTimeInUnix(Date.now())}`,
      resizeOptions: {
        width: 800,
        withoutEnlargement: true,
      },
      maxFileSize: ASSET_MAX_IMAGE_UPLOAD_SIZE,
    });

    const image = fileData.get("image") as string;
    if (!image) return;

    const signedUrl = await createSignedUrl({
      filename: image,
      bucketName: "kits",
    });

    await updateKit({
      id: kitId,
      image: signedUrl,
      imageExpiration: oneDayFromNow(),
      createdById: userId,
      organizationId,
    });
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: isLikeShelfError(cause)
        ? cause.message
        : "Something went wrong while updating image for kit.",
      additionalData: { kitId, userId, field: "image" },
      label,
    });
  }
}

export async function refreshExpiredKitImages<
  T extends {
    id: string;
    organizationId: string;
    image: string | null;
    imageExpiration: Date | null;
  },
>(kits: T[]): Promise<T[]> {
  const now = new Date();
  const expiredKits = kits.filter(
    (k) => k.image && k.imageExpiration && new Date(k.imageExpiration) < now
  );

  if (expiredKits.length === 0) return kits;

  const BATCH_SIZE = 10;

  const refreshKit = async (kit: (typeof expiredKits)[number]) => {
    try {
      const imagePath = extractStoragePath(kit.image!, "kits");
      if (!imagePath || !isOwnKitImagePath(imagePath, kit.id)) return null;

      const newImageUrl = await createSignedUrl({
        filename: imagePath,
        bucketName: "kits",
      });

      const newExpiration = threeDaysFromNow();

      await db.kit.update({
        where: { id: kit.id, organizationId: kit.organizationId },
        data: { image: newImageUrl, imageExpiration: newExpiration },
      });

      return { id: kit.id, image: newImageUrl, imageExpiration: newExpiration };
    } catch {
      Logger.info(
        `Failed to refresh image for kit ${kit.id}, proceeding with stale URL`
      );
      return null;
    }
  };

  const refreshed = new Map<string, { image: string; imageExpiration: Date }>();
  for (let i = 0; i < expiredKits.length; i += BATCH_SIZE) {
    const batch = expiredKits.slice(i, i + BATCH_SIZE);
    const results = await Promise.allSettled(batch.map(refreshKit));
    for (const result of results) {
      if (result.status === "fulfilled" && result.value) {
        refreshed.set(result.value.id, {
          image: result.value.image,
          imageExpiration: result.value.imageExpiration,
        });
      }
    }
  }

  return kits.map((k) => {
    const fresh = refreshed.get(k.id);
    return fresh ? { ...k, ...fresh } : k;
  });
}

export async function refreshKitImage({
  kitId,
  organizationId,
  userId,
}: {
  kitId: Kit["id"];
  organizationId: Kit["organizationId"];
  userId: User["id"];
}) {
  const storedKit = await db.kit.findFirst({
    where: { id: kitId, organizationId },
    select: { image: true },
  });

  const imagePath = storedKit?.image
    ? extractStoragePath(storedKit.image, "kits")
    : null;

  if (!imagePath || !isOwnKitImagePath(imagePath, kitId)) {
    throw new ShelfError({
      cause: null,
      message: "Cannot find kit filename",
      additionalData: { userId, kitId, organizationId },
      label,
      status: 404,
      shouldBeCaptured: false,
    });
  }

  const signedUrl = await createSignedUrl({
    filename: imagePath,
    bucketName: "kits",
  });

  return updateKit({
    id: kitId,
    image: signedUrl,
    imageExpiration: threeDaysFromNow(),
    createdById: userId,
    organizationId,
  });
}

export async function getPaginatedAndFilterableKits<
  T extends Prisma.KitInclude,
>({
  request,
  organizationId,
  extraInclude,
  currentBookingId,
  canSeeAllCustody,
  userId,
}: {
  request: LoaderFunctionArgs["request"];
  organizationId: Organization["id"];
  extraInclude?: T;
  currentBookingId?: Booking["id"];
  canSeeAllCustody: boolean;
  userId: User["id"];
}) {
  function hasAssetsIncluded(
    extraInclude?: Prisma.KitInclude
  ): extraInclude is Prisma.KitInclude & { assetKits: boolean } {
    return !!extraInclude?.assetKits;
  }

  const searchParams = getCurrentSearchParams(request);
  const paramsValues = getParamsValues(searchParams);

  const status =
    searchParams.get("status") === "ALL"
      ? null
      : (searchParams.get("status") as KitStatus | null);
  const requestedTeamMembers = searchParams.getAll("teamMember");

  const {
    page,
    perPageParam,
    search,
    hideUnavailable,
    bookingFrom,
    bookingTo,
  } = paramsValues;

  const cookie = await updateCookieWithPerPage(request, perPageParam);
  const { perPage } = cookie;

  const teamMemberIds = await scopeCustodianFilterIds({
    teamMemberIds: requestedTeamMembers,
    canSeeAllCustody,
    userId,
    organizationId,
  });

  try {
    const skip = page > 1 ? (page - 1) * perPage : 0;
    const take = perPage >= 1 && perPage <= 100 ? perPage : 200;

    const where: Prisma.KitWhereInput = { organizationId };

    if (search) {
      const searchTerm = search.toLowerCase().trim();
      where.OR = [
        { name: { contains: searchTerm, mode: "insensitive" } },
        {
          barcodes: {
            some: { value: { contains: searchTerm, mode: "insensitive" } },
          },
        },
      ];
    }

    if (status) {
      where.status = status;
    }

    if (teamMemberIds.length) {
      Object.assign(where, {
        custody: { custodianId: { in: teamMemberIds } },
      });
    }

    if (currentBookingId && hideUnavailable) {
      where.assetKits = {
        every: {
          asset: {
            organizationId,
            OR: [
              { type: AssetType.QUANTITY_TRACKED },
              { custody: { none: {} } },
            ],
          },
        },
      };

      if (bookingFrom && bookingTo) {
        const overlapsWindow: Prisma.BookingWhereInput["OR"] = [
          { from: { lte: bookingTo }, to: { gte: bookingFrom } },
          { from: { gte: bookingFrom }, to: { lte: bookingTo } },
        ];

        const kitWhere: Prisma.KitWhereInput[] = [
          {
            assetKits: {
              none: {
                asset: {
                  type: AssetType.INDIVIDUAL,
                  bookingAssets: {
                    some: {
                      booking: {
                        id: { not: currentBookingId },
                        status: BookingStatus.RESERVED,
                        OR: overlapsWindow,
                      },
                    },
                  },
                },
              },
            },
          },
          {
            OR: [
              { status: KitStatus.AVAILABLE },
              {
                assetKits: {
                  none: {
                    asset: {
                      type: AssetType.INDIVIDUAL,
                      bookingAssets: {
                        some: {
                          booking: {
                            id: { not: currentBookingId },
                            status: {
                              in: [
                                BookingStatus.ONGOING,
                                BookingStatus.OVERDUE,
                              ],
                            },
                            OR: overlapsWindow,
                          },
                        },
                      },
                    },
                  },
                },
              },
            ],
          },
        ];

        const heldKits = await findKitsHeldByOtherBookings({
          bookingId: currentBookingId,
          from: bookingFrom,
          to: bookingTo,
          organizationId,
        });
        if (heldKits.length > 0) {
          kitWhere.push({ id: { notIn: heldKits.map((kit) => kit.id) } });
        }

        where.AND = kitWhere;
      }
    }

    if (
      currentBookingId &&
      hideUnavailable === true &&
      (!bookingFrom || !bookingTo)
    ) {
      throw new ShelfError({
        cause: null,
        message: "Booking dates are needed to hide unavailable kit.",
        additionalData: { hideUnavailable, bookingFrom, bookingTo },
        label,
      });
    }

    const include = {
      ...extraInclude,
      ...KITS_INCLUDE_FIELDS,
    } as MergeInclude<typeof KITS_INCLUDE_FIELDS, T>;

    let [kits, totalKits, totalKitsWithoutAssets] = await Promise.all([
      db.kit.findMany({
        skip,
        take,
        where,
        include,
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      }),
      db.kit.count({ where }),
      db.kit.count({
        where: { organizationId, assetKits: { none: {} } },
      }),
    ]);

    if (hideUnavailable && hasAssetsIncluded(extraInclude)) {
      kits = kits.filter((kit) => {
        const ak = (kit as { assetKits?: unknown[] }).assetKits;
        return Array.isArray(ak) && ak.length > 0;
      });
    }

    const totalPages = Math.ceil(totalKits / perPage);

    return {
      page,
      perPage,
      kits,
      totalKits: hideUnavailable
        ? totalKits - totalKitsWithoutAssets
        : totalKits,
      totalPages,
      search,
    };
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: "Something went wrong while fetching kits",
      additionalData: { page, perPage, organizationId },
      label,
    });
  }
}

type KitWithInclude<T extends Prisma.KitInclude | undefined> =
  T extends Prisma.KitInclude
    ? Prisma.KitGetPayload<{
        include: MergeInclude<typeof GET_KIT_STATIC_INCLUDES, T>;
      }>
    : Prisma.KitGetPayload<{ include: typeof GET_KIT_STATIC_INCLUDES }>;

export async function getKit<const T extends Prisma.KitInclude | undefined>({
  id,
  organizationId,
  extraInclude,
  userOrganizations,
  request,
}: Pick<Kit, "id" | "organizationId"> & {
  extraInclude?: T;
  userOrganizations?: Pick<UserOrganization, "organizationId">[];
  request?: Request;
}) {
  try {
    const otherOrganizationIds = userOrganizations?.map(
      (org) => org.organizationId
    );

    const includes = {
      ...GET_KIT_STATIC_INCLUDES,
      ...extraInclude,
    } as MergeInclude<typeof GET_KIT_STATIC_INCLUDES, T>;

    const kit = await db.kit.findFirstOrThrow({
      where: {
        OR: [
          { id, organizationId },
          ...(userOrganizations?.length
            ? [{ id, organizationId: { in: otherOrganizationIds } }]
            : []),
        ],
      },
      include: includes,
    });

    if (
      userOrganizations?.length &&
      kit.organizationId !== organizationId &&
      otherOrganizationIds?.includes(kit.organizationId)
    ) {
      const redirectTo =
        typeof request !== "undefined"
          ? getRedirectUrlFromRequest(request)
          : undefined;

      throw new ShelfError({
        cause: null,
        title: "Kit not found",
        message: "",
        additionalData: {
          model: "kit",
          organization: userOrganizations.find(
            (org) => org.organizationId === kit.organizationId
          ),
          redirectTo,
        },
        label,
        status: 404,
        shouldBeCaptured: false,
      });
    }

    return kit as KitWithInclude<T>;
  } catch (cause) {
    const isShelfError = isLikeShelfError(cause);

    throw new ShelfError({
      cause,
      title: "Kit not found",
      message:
        "The kit you are trying to access does not exist or you do not have permission to access it.",
      additionalData: {
        id,
        ...(isShelfError ? cause.additionalData : {}),
      },
      label,
      shouldBeCaptured: isShelfError
        ? cause.shouldBeCaptured
        : !isNotFoundError(cause),
    });
  }
}

export async function getAssetsForKits({
  request,
  organizationId,
  extraWhere,
  kitId,
  ignoreFilters,
  archivedFilter,
}: {
  request: LoaderFunctionArgs["request"];
  organizationId: Organization["id"];
  kitId: Kit["id"];
  extraWhere?: Prisma.AssetWhereInput;
  ignoreFilters?: boolean;
  archivedFilter: ArchivedFilter;
}) {
  const searchParams = getCurrentSearchParams(request);
  const paramsValues = getParamsValues(searchParams);
  const { page, perPageParam, search, orderBy, orderDirection } = paramsValues;

  const cookie = await updateCookieWithPerPage(request, perPageParam);
  const { perPage } = cookie;

  try {
    const skip = page > 1 ? (page - 1) * perPage : 0;
    const take = perPage >= 1 && perPage <= 100 ? perPage : 20;
    const where: Prisma.AssetWhereInput = {
      organizationId,
      assetKits: { some: { kitId } },
    };
    applyArchivedFilter(where, archivedFilter);

    if (search && !ignoreFilters) {
      const searchTerm = search.toLowerCase().trim();
      where.OR = [
        { title: { contains: searchTerm, mode: "insensitive" } },
        {
          barcodes: {
            some: { value: { contains: searchTerm, mode: "insensitive" } },
          },
        },
      ];
    }

    const finalQuery = {
      ...where,
      ...extraWhere,
    };

    const [items, totalItems] = await Promise.all([
      db.asset.findMany({
        skip,
        take,
        where: finalQuery,
        select: KIT_SELECT_FIELDS_FOR_LIST_ITEMS,
        orderBy: [
          { [orderBy]: orderDirection },
          ...(orderBy !== "id" ? [{ id: "asc" as const }] : []),
        ],
      }),
      db.asset.count({ where: finalQuery }),
    ]);

    const totalPages = Math.ceil(totalItems / perPage);

    return { page, perPage, search, items, totalItems, totalPages };
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: "Fail to fetch paginated and filterable assets",
      additionalData: {
        organizationId,
        paramsValues,
      },
      label,
    });
  }
}

type KitForDeletion = {
  id: Kit["id"];
  name: Kit["name"];
  image: Kit["image"];
  assets: Array<{
    id: string;
    title: string;
    type: AssetType;
    unitOfMeasure: string | null;
    kitQuantity: number;
  }>;
  custody: {
    id: string;
    custodian: {
      id: string;
      name: string;
      user: {
        id: string;
        firstName: string | null;
        lastName: string | null;
        displayName: string | null;
      } | null;
    };
  } | null;
};

async function performKitDeletion({
  kits,
  organizationId,
  userId,
}: {
  kits: KitForDeletion[];
  organizationId: Kit["organizationId"];
  userId: string;
}) {
  if (kits.length === 0) return;

  const kitIdsToDelete = kits.map((k) => k.id);
  const inCustodyKits = kits.filter((k) => !!k.custody);
  const allAssetIds = kits.flatMap((k) => k.assets.map((a) => a.id));

  let actorLink = "";
  if (allAssetIds.length > 0) {
    const actor = await getUserByID(userId, {
      select: {
        firstName: true,
        lastName: true,
        displayName: true,
      } satisfies Prisma.UserSelect,
    });
    actorLink = wrapUserLinkForNote({ ...actor, id: userId });
  }

  const releasedQty = new Map<string, number | null>();
  const releasedQtyKey = (kitCustodyId: string, assetId: string) =>
    `${kitCustodyId}:${assetId}`;

  await db.$transaction(async (tx) => {
    const kitCustodyIds = inCustodyKits
      .map((k) => k.custody?.id)
      .filter((id): id is string => Boolean(id));

    if (kitCustodyIds.length > 0) {
      const inheritedCustodyRows = await tx.custody.findMany({
        where: { kitCustodyId: { in: kitCustodyIds } },
        select: {
          assetId: true,
          teamMemberId: true,
          kitCustodyId: true,
          quantity: true,
        },
      });

      if (inheritedCustodyRows.length > 0) {
        const kitByKitCustodyId = new Map(
          inCustodyKits.map((k) => [k.custody!.id, k])
        );

        const assetById = new Map(
          kits.flatMap((k) => k.assets).map((a) => [a.id, a])
        );

        for (const row of inheritedCustodyRows) {
          releasedQty.set(
            releasedQtyKey(row.kitCustodyId!, row.assetId),
            row.quantity
          );
        }

        await recordEvents(
          inheritedCustodyRows.map((row) => {
            const sourceKit = kitByKitCustodyId.get(row.kitCustodyId!);
            const asset = assetById.get(row.assetId);
            return {
              organizationId,
              actorUserId: userId,
              action: "CUSTODY_RELEASED" as const,
              entityType: "ASSET" as const,
              entityId: row.assetId,
              assetId: row.assetId,
              kitId: sourceKit?.id,
              teamMemberId: row.teamMemberId,
              targetUserId:
                sourceKit?.custody?.custodian?.user?.id ?? undefined,
              meta: {
                viaKit: true,
                viaKitDelete: true,
                ...(asset ? assetQtyMeta(asset, row.quantity) : {}),
              },
            };
          }),
          tx
        );
      }
    }

    if (allAssetIds.length > 0) {
      await recordEvents(
        kits.flatMap((k) =>
          k.assets.map((asset) => ({
            organizationId,
            actorUserId: userId,
            action: "ASSET_KIT_CHANGED" as const,
            entityType: "ASSET" as const,
            entityId: asset.id,
            assetId: asset.id,
            kitId: k.id,
            field: "kitId",
            fromValue: k.id,
            toValue: null,
            meta: { ...assetQtyMeta(asset, asset.kitQuantity) },
          }))
        ),
        tx
      );
    }

    const aksToDelete = await tx.assetKit.findMany({
      where: { kitId: { in: kitIdsToDelete }, organizationId },
      select: { id: true },
    });
    const aksToDeleteIds = aksToDelete.map((ak: { id: string }) => ak.id);

    await removeKitSlicesFromPlanningBookings(tx, aksToDeleteIds, {
      actorUserId: userId,
      organizationId,
      reason: "kit-deleted",
    });
    await mergeStandaloneCollisionsForKitDetachment(tx, aksToDeleteIds);
    await preserveKitDrivenPlacements(tx, aksToDeleteIds);

    await tx.kit.deleteMany({
      where: { id: { in: kitIdsToDelete }, organizationId },
    });

    if (allAssetIds.length > 0) {
      const assetsWithRemainingCustody = await tx.custody.findMany({
        where: { assetId: { in: allAssetIds } },
        select: { assetId: true },
      });
      const stillCustodiedAssetIds = new Set(
        assetsWithRemainingCustody.map((c) => c.assetId)
      );
      const assetsToFlipAvailable = allAssetIds.filter(
        (assetId) => !stillCustodiedAssetIds.has(assetId)
      );
      await releaseAssetsToAvailableUnlessCheckedOut(
        tx,
        assetsToFlipAvailable,
        organizationId
      );
    }

    const noteData = kits.flatMap((k) => {
      const kitName = wrapNameForNote(k.name);
      const kitCustody = k.custody;
      const custodianDisplay = kitCustody?.custodian
        ? wrapCustodianForNote({ teamMember: kitCustody.custodian })
        : "**Unknown Custodian**";
      return k.assets.map((asset) => {
        const releaseKey = kitCustody
          ? releasedQtyKey(kitCustody.id, asset.id)
          : null;
        if (releaseKey && releasedQty.has(releaseKey)) {
          const count = formatUnitCount(asset, releasedQty.get(releaseKey));
          const custodyPhrase = count ? `custody of ${count}` : "custody";
          return {
            content: `${actorLink} released ${custodianDisplay}'s ${custodyPhrase} when kit ${kitName} was deleted.`,
            type: "UPDATE" as const,
            userId,
            assetId: asset.id,
          };
        }
        const count = formatUnitCount(asset, asset.kitQuantity);
        return {
          content: `${actorLink} deleted kit ${kitName}, which removed ${
            count ?? "this asset"
          } from it.`,
          type: "UPDATE" as const,
          userId,
          assetId: asset.id,
        };
      });
    });
    if (noteData.length > 0) {
      await tx.note.createMany({ data: noteData });
    }
  });

  const kitWithImages = kits.filter((k) => !!k.image);
  await Promise.all(
    kitWithImages.map((k) => deleteKitImage({ url: k.image!, kitId: k.id }))
  );
}

export async function assertKitDeleteConfirmed({
  id,
  organizationId,
  confirmation,
}: {
  id: string;
  organizationId: string;
  confirmation: string | null | undefined;
}) {
  await assertDeleteConfirmedFor({
    confirmation,
    findName: () =>
      db.kit
        .findFirst({ where: { id, organizationId }, select: { name: true } })
        .then((kit) => kit?.name ?? null),
    label,
  });
}

export async function deleteKit({
  id,
  organizationId,
  actorUserId,
}: {
  id: Kit["id"];
  organizationId: Kit["organizationId"];
  actorUserId: string;
}) {
  try {
    const kitRow = await db.kit.findUniqueOrThrow({
      where: { id, organizationId },
      select: {
        id: true,
        name: true,
        image: true,
        assetKits: {
          select: {
            quantity: true,
            asset: {
              select: {
                id: true,
                title: true,
                type: true,
                unitOfMeasure: true,
              },
            },
          },
        },
        custody: {
          select: {
            id: true,
            custodian: {
              select: {
                id: true,
                name: true,
                user: {
                  select: {
                    id: true,
                    firstName: true,
                    lastName: true,
                    displayName: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    const kit = {
      ...kitRow,
      assets: (kitRow.assetKits ?? []).map((ak) => ({
        ...ak.asset,
        kitQuantity: ak.quantity,
      })),
    };

    await performKitDeletion({
      kits: [kit],
      organizationId,
      userId: actorUserId,
    });

    return kit;
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: "Something went wrong while deleting kit",
      additionalData: { id, organizationId, userId: actorUserId },
      label,
    });
  }
}

export async function deleteKitImage({
  url,
  kitId,
  bucketName = "kits",
}: {
  url: string;
  kitId: Kit["id"];
  bucketName?: string;
}) {
  try {
    const path = extractStoragePath(url, bucketName);
    if (!path) {
      throw new ShelfError({
        cause: null,
        message: "Cannot extract the image path from the URL",
        additionalData: { url, kitId, bucketName },
        label,
      });
    }

    if (!isOwnKitImagePath(path, kitId)) {
      throw new ShelfError({
        cause: null,
        message: "Refused to delete a kit image outside the kit's own folder",
        additionalData: { kitId, path, bucketName },
        label,
      });
    }

    const { error } = await getSupabaseAdmin()
      .storage.from(bucketName)
      .remove([path]);

    if (error) {
      throw error;
    }

    return true;
  } catch (cause) {
    Logger.error(
      new ShelfError({
        cause,
        message: "Failed to delete kit image",
        additionalData: { url, kitId, bucketName },
        label,
      })
    );
  }
}

export async function releaseCustody({
  kitId,
  userId,
  organizationId,
}: {
  kitId: Kit["id"];
  userId: string;
  organizationId: Kit["organizationId"];
}) {
  try {
    const [kitRow, actor] = await Promise.all([
      db.kit.findUniqueOrThrow({
        where: { id: kitId, organizationId },
        select: {
          id: true,
          name: true,
          assetKits: {
            where: { asset: { archivedAt: null } },
            select: {
              asset: {
                select: {
                  id: true,
                  title: true,
                  type: true,
                  unitOfMeasure: true,
                },
              },
            },
          },
          createdBy: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              displayName: true,
            },
          },
          custody: {
            select: {
              id: true,
              custodian: { include: { user: true } },
            },
          },
        },
      }),
      getUserByID(userId, {
        select: {
          firstName: true,
          lastName: true,
          displayName: true,
        } satisfies Prisma.UserSelect,
      }),
    ]);

    const kit = {
      ...kitRow,
      assets: (kitRow.assetKits ?? []).map((ak) => ak.asset),
    };

    const actorLink = wrapUserLinkForNote({ ...actor, id: userId });
    const custodianDisplay = kit.custody?.custodian
      ? wrapCustodianForNote({ teamMember: kit.custody.custodian })
      : "**Unknown Custodian**";
    const kitLink = wrapLinkForNote(`/kits/${kit.id}`, kit.name.trim());

    const releasedQtyByAssetId = new Map<string, number | null>();

    await db.$transaction(async (tx) => {
      const kitCustodyId = kit.custody?.id;
      const inheritedCustodyRows = kitCustodyId
        ? await tx.custody.findMany({
            where: { kitCustodyId },
            select: {
              assetId: true,
              teamMemberId: true,
              kitCustodyId: true,
              quantity: true,
            },
          })
        : [];

      const assetById = new Map(kit.assets.map((a) => [a.id, a]));

      if (inheritedCustodyRows.length > 0) {
        for (const row of inheritedCustodyRows) {
          releasedQtyByAssetId.set(row.assetId, row.quantity);
        }
        await recordEvents(
          inheritedCustodyRows.map((row) => {
            const asset = assetById.get(row.assetId);
            return {
              organizationId,
              actorUserId: userId,
              action: "CUSTODY_RELEASED" as const,
              entityType: "ASSET" as const,
              entityId: row.assetId,
              assetId: row.assetId,
              kitId: kit.id,
              teamMemberId: row.teamMemberId,
              targetUserId: kit.custody?.custodian?.user?.id ?? undefined,
              meta: {
                viaKit: true,
                ...(asset ? assetQtyMeta(asset, row.quantity) : {}),
              },
            };
          }),
          tx
        );
      }

      await tx.kit.update({
        where: { id: kitId, organizationId },
        data: {
          status: KitStatus.AVAILABLE,
          custody: { delete: true },
        },
      });

      const assetIds = kit.assets.map((a) => a.id);
      const assetsWithRemainingCustody = await tx.custody.findMany({
        where: { assetId: { in: assetIds } },
        select: { assetId: true },
      });
      const stillCustodiedAssetIds = new Set(
        assetsWithRemainingCustody.map((c) => c.assetId)
      );
      const assetsToFlipAvailable = assetIds.filter(
        (id) => !stillCustodiedAssetIds.has(id)
      );
      await releaseAssetsToAvailableUnlessCheckedOut(
        tx,
        assetsToFlipAvailable,
        organizationId
      );
    });

    const releaseNoteData = kit.assets.map((asset) => {
      const count = formatUnitCount(asset, releasedQtyByAssetId.get(asset.id));
      const custodyPhrase = count ? `custody of ${count}` : "custody";
      return {
        content: `${actorLink} released ${custodianDisplay}'s ${custodyPhrase} via kit: ${kitLink}.`,
        type: "UPDATE" as const,
        userId,
        assetId: asset.id,
      };
    });
    if (releaseNoteData.length > 0) {
      await db.note.createMany({ data: releaseNoteData });
    }

    return kit;
  } catch (cause) {
    throw new ShelfError({
      cause,
      message:
        "Something went wrong while releasing the custody. Please try again or contact support.",
      additionalData: { kitId },
      label: "Custody",
    });
  }
}

function isSliceStillOut(slice: {
  checkedOutAt: Date | null;
  checkedInAt: Date | null;
}): boolean {
  if (!slice.checkedInAt) return true;
  return slice.checkedOutAt !== null && slice.checkedInAt < slice.checkedOutAt;
}

type KitBookingCustodian = {
  custodianUser: Pick<
    User,
    "firstName" | "lastName" | "displayName" | "profilePicture"
  > | null;
  custodianTeamMember: { name: string } | null;
};

async function getBookingCustodiansHoldingKits(
  kitIds: Kit["id"][],
  organizationIds: Kit["organizationId"][]
): Promise<Map<Kit["id"], KitBookingCustodian>> {
  const membershipRows = await db.assetKit.findMany({
    where: { kitId: { in: kitIds }, organizationId: { in: organizationIds } },
    select: { id: true, kitId: true },
  });
  const kitIdByAssetKitId = new Map(
    membershipRows.map((row) => [row.id, row.kitId])
  );

  const bookedSlices = await db.bookingAsset.findMany({
    where: {
      booking: {
        status: { in: [BookingStatus.ONGOING, BookingStatus.OVERDUE] },
        organizationId: { in: organizationIds },
      },
      OR: [
        { sourceKitId: { in: kitIds } },
        { assetKitId: { in: [...kitIdByAssetKitId.keys()] } },
        {
          sourceKitId: null,
          assetKitId: null,
          asset: {
            type: AssetType.INDIVIDUAL,
            assetKits: { some: { kitId: { in: kitIds } } },
          },
        },
      ],
    },
    orderBy: [
      { checkedOutAt: { sort: "desc", nulls: "last" } },
      { bookingId: "asc" },
      { id: "asc" },
    ],
    select: {
      assetKitId: true,
      sourceKitId: true,
      checkedOutAt: true,
      checkedInAt: true,
      asset: { select: { type: true, assetKits: { select: { kitId: true } } } },
      booking: {
        select: {
          custodianTeamMember: { select: { name: true } },
          custodianUser: {
            select: {
              firstName: true,
              lastName: true,
              displayName: true,
              profilePicture: true,
            },
          },
        },
      },
    },
  });

  const requestedKitIds = new Set(kitIds);
  const custodianByKitId = new Map<Kit["id"], KitBookingCustodian>();

  for (const slice of bookedSlices) {
    if (!isSliceStillOut(slice)) continue;

    const heldKitIds = resolveSliceKitIds(
      {
        assetKitId: slice.assetKitId,
        sourceKitId: slice.sourceKitId,
        assetType: slice.asset.type,
        assetKits: slice.asset.assetKits,
      },
      kitIdByAssetKitId
    );

    for (const kitId of heldKitIds) {
      if (!requestedKitIds.has(kitId) || custodianByKitId.has(kitId)) continue;
      custodianByKitId.set(kitId, slice.booking);
    }
  }

  return custodianByKitId;
}

function kitCarriesOwnCustodian(kit: Kit): boolean {
  const custody = (kit as { custody?: { custodian?: unknown } | null }).custody;
  return Boolean(custody?.custodian);
}

export async function updateKitsWithBookingCustodians<T extends Kit>(
  kits: T[]
): Promise<T[]> {
  try {
    const checkedOutKitIds = kits
      .filter((kit) => kit.status === KitStatus.CHECKED_OUT)
      .map((kit) => kit.id);

    if (checkedOutKitIds.length === 0) {
      return kits;
    }

    const organizationIds = [...new Set(kits.map((kit) => kit.organizationId))];
    const custodianByKitId = await getBookingCustodiansHoldingKits(
      checkedOutKitIds,
      organizationIds
    );
    const checkedOutKitIdSet = new Set(checkedOutKitIds);

    return kits.map((kit): T => {
      if (!checkedOutKitIdSet.has(kit.id)) {
        return kit;
      }

      const holdingCustodian = custodianByKitId.get(kit.id);
      const custodianUser = holdingCustodian?.custodianUser;
      const custodianTeamMember = holdingCustodian?.custodianTeamMember;

      if (custodianUser) {
        return {
          ...kit,
          custody: {
            custodian: {
              name: resolveUserDisplayName(custodianUser),
              user: custodianUser,
            },
          },
        };
      }

      if (custodianTeamMember) {
        return {
          ...kit,
          custody: { custodian: { name: custodianTeamMember.name } },
        };
      }

      if (!kitCarriesOwnCustodian(kit)) {
        Logger.error(
          new ShelfError({
            cause: null,
            message: "Could not find custodian for kit",
            additionalData: { kit },
            label,
          })
        );
      }

      return kit;
    });
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: "Failed to update kits with booking custodian",
      additionalData: { kits },
      label,
    });
  }
}

type CurrentBookingType = {
  id: string;
  name: string;
  custodianUser: Pick<
    User,
    "id" | "firstName" | "lastName" | "displayName" | "profilePicture"
  > | null;
  custodianTeamMember: Pick<TeamMember, "name" | "userId"> | null;
  status: BookingStatus;
  from: Booking["from"];
};

export function getKitCurrentBooking(kit: {
  id: string;
  assetKits: {
    id: string;
    asset: {
      type: AssetType;
      bookingAssets: {
        assetKitId: string | null;
        sourceKitId: string | null;
        checkedOutAt: Date | null;
        checkedInAt: Date | null;
        booking: CurrentBookingType;
      }[];
    };
  }[];
}): CurrentBookingType | undefined {
  const kitIdByAssetKitId = new Map(
    kit.assetKits.map((membership) => [membership.id, kit.id])
  );

  const holdingSlices = kit.assetKits.flatMap((membership) =>
    membership.asset.bookingAssets.filter(
      (slice) =>
        (slice.booking.status === BookingStatus.ONGOING ||
          slice.booking.status === BookingStatus.OVERDUE) &&
        resolveSliceKitIds(
          {
            assetKitId: slice.assetKitId,
            sourceKitId: slice.sourceKitId,
            assetType: membership.asset.type,
            assetKits: [{ kitId: kit.id }],
          },
          kitIdByAssetKitId
        ).has(kit.id) &&
        isSliceStillOut(slice)
    )
  );

  const [newest] = holdingSlices.sort((a, b) => {
    const aOut = a.checkedOutAt?.getTime() ?? null;
    const bOut = b.checkedOutAt?.getTime() ?? null;
    if (aOut !== bOut) {
      if (aOut === null) return 1;
      if (bOut === null) return -1;
      return bOut - aOut;
    }
    if (a.booking.id === b.booking.id) return 0;
    return a.booking.id < b.booking.id ? -1 : 1;
  });

  return newest?.booking;
}

export async function bulkDeleteKits({
  kitIds,
  organizationId,
  userId,
  currentSearchParams,
  confirmation,
}: {
  kitIds: Kit["id"][];
  organizationId: Kit["organizationId"];
  userId: User["id"];
  currentSearchParams?: string | null;
  confirmation: string | null | undefined;
}) {
  try {
    const where: Prisma.KitWhereInput = kitIds.includes(ALL_SELECTED_KEY)
      ? getKitsWhereInput({
          organizationId,
          currentSearchParams,
          allowedTeamMemberIds: "all",
        })
      : { id: { in: kitIds }, organizationId };

    const kitRows = await db.kit.findMany({
      where,
      select: {
        id: true,
        name: true,
        image: true,
        assetKits: {
          select: {
            quantity: true,
            asset: {
              select: {
                id: true,
                title: true,
                type: true,
                unitOfMeasure: true,
              },
            },
          },
        },
        custody: {
          select: {
            id: true,
            custodian: {
              select: {
                id: true,
                name: true,
                user: {
                  select: {
                    id: true,
                    firstName: true,
                    lastName: true,
                    displayName: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    assertBulkDeleteConfirmed({
      selectedIds: kitIds,
      confirmation,
      matchedCount: kitRows.length,
      noun: { one: "kit", many: "kits" },
      label,
    });

    const kits = kitRows.map((k) => ({
      ...k,
      assets: (k.assetKits ?? []).map((ak) => ({
        ...ak.asset,
        kitQuantity: ak.quantity,
      })),
    }));

    await performKitDeletion({
      kits,
      organizationId,
      userId,
    });
  } catch (cause) {
    rethrowIfClientError(cause);

    throw new ShelfError({
      cause,
      message: "Something went wrong while bulk deleting kits.",
      additionalData: { kitIds, organizationId, userId },
      label,
    });
  }
}

export async function bulkAssignKitCustody({
  kitIds,
  organizationId,
  custodianId,
  custodianName,
  userId,
  currentSearchParams,
  allowedTeamMemberIds,
}: {
  kitIds: Kit["id"][];
  organizationId: Kit["organizationId"];
  custodianId: TeamMember["id"];
  custodianName: TeamMember["name"];
  userId: User["id"];
  currentSearchParams?: string | null;
  allowedTeamMemberIds: AllowedCustodianFilterIds;
}) {
  try {
    const where: Prisma.KitWhereInput = kitIds.includes(ALL_SELECTED_KEY)
      ? getKitsWhereInput({
          organizationId,
          currentSearchParams,
          allowedTeamMemberIds,
        })
      : { id: { in: kitIds }, organizationId };

    const [kits, user, custodianTeamMember] = await Promise.all([
      db.kit.findMany({
        where,
        select: {
          id: true,
          name: true,
          status: true,
          assetKits: {
            where: { asset: { archivedAt: null } },
            select: {
              asset: {
                select: {
                  id: true,
                  title: true,
                  status: true,
                  type: true,
                  quantity: true,
                  unitOfMeasure: true,
                },
              },
            },
          },
        },
      }),
      getUserByID(userId, {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          displayName: true,
        } satisfies Prisma.UserSelect,
      }),
      db.teamMember.findFirst({
        where: { id: custodianId, organizationId },
        select: {
          id: true,
          name: true,
          user: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              displayName: true,
            },
          },
        },
      }),
    ]);

    const someKitsNotAvailable = kits.some((kit) => kit.status !== "AVAILABLE");
    if (someKitsNotAvailable) {
      throw new ShelfError({
        cause: null,
        message:
          "There are some unavailable kits. Please make sure you are selecting only available kits.",
        label,
        status: 400,
        shouldBeCaptured: false,
      });
    }

    const allAssetsOfAllKits = kits.flatMap((kit) =>
      (kit.assetKits ?? []).map((ak) => ({
        ...ak.asset,
        kit: { id: kit.id, name: kit.name },
      }))
    );

    const someAssetsUnavailable = allAssetsOfAllKits.some(
      (asset) =>
        asset.type !== "QUANTITY_TRACKED" && asset.status !== "AVAILABLE"
    );
    if (someAssetsUnavailable) {
      throw new ShelfError({
        cause: null,
        message:
          "There are some unavailable assets in some kits. Please make sure you have all available assets in kits.",
        label,
        status: 400,
        shouldBeCaptured: false,
      });
    }

    return await db.$transaction(async (tx) => {
      await assertTeamMemberBelongsToOrg(
        { teamMemberId: custodianId, organizationId },
        tx
      );

      await assertKitsCustodyAssignable(tx, {
        kitIds: kits.map((kit) => kit.id),
        organizationId,
      });

      await lockAssetsForArchiveGuard(
        tx,
        allAssetsOfAllKits.map((asset) => asset.id),
        organizationId
      );

      await assertKitsHaveActiveAssets(tx, {
        kitIds: kits.map((kit) => kit.id),
        organizationId,
        action: "custody",
      });

      await tx.kitCustody.createMany({
        data: kits.map((kit) => ({
          custodianId,
          kitId: kit.id,
        })),
      });

      await tx.kit.updateMany({
        where: { id: { in: kits.map((kit) => kit.id) } },
        data: { status: KitStatus.IN_CUSTODY },
      });

      const kitCustodyRows = await tx.kitCustody.findMany({
        where: { kitId: { in: kits.map((kit) => kit.id) } },
        select: { id: true, kitId: true },
      });
      const kitCustodyByKitId = new Map(
        kitCustodyRows.map((kc) => [kc.kitId, kc.id])
      );

      const inheritDataPerKit = await Promise.all(
        kits.map(async (kit) => {
          const kitCustodyId = kitCustodyByKitId.get(kit.id);
          if (!kitCustodyId) return [];
          return buildKitCustodyInheritData({
            tx,
            kitId: kit.id,
            kitCustodyId,
            teamMemberId: custodianId,
            assetIds: (kit.assetKits ?? []).map((ak) => ak.asset.id),
          });
        })
      );
      const inheritData = inheritDataPerKit.flat();
      if (inheritData.length > 0) {
        await tx.custody.createMany({ data: inheritData });
      }

      const activeMemberIds = new Set(
        (
          await tx.asset.findMany({
            where: {
              id: { in: allAssetsOfAllKits.map((asset) => asset.id) },
              organizationId,
              archivedAt: null,
            },
            select: { id: true },
          })
        ).map((asset) => asset.id)
      );
      const custodyMembers = allAssetsOfAllKits.filter((asset) =>
        activeMemberIds.has(asset.id)
      );

      const inheritedQtyByKey = new Map(
        inheritData.map((row) => [
          `${row.kitCustodyId}:${row.assetId}`,
          row.quantity ?? 0,
        ])
      );
      const inheritedQtyFor = (asset: { id: string; kit?: { id: string } }) => {
        const kitCustodyId = asset.kit
          ? kitCustodyByKitId.get(asset.kit.id)
          : undefined;
        return kitCustodyId
          ? inheritedQtyByKey.get(`${kitCustodyId}:${asset.id}`)
          : undefined;
      };

      await setCustodyDrivenAssetStatus(
        tx,
        custodyMembers.map((asset) => asset.id),
        organizationId,
        AssetStatus.IN_CUSTODY
      );

      const actor = wrapUserLinkForNote({ ...user, id: userId });
      const custodianDisplay = custodianTeamMember
        ? wrapCustodianForNote({ teamMember: custodianTeamMember })
        :
          wrapNameForNote(custodianName);
      await tx.note.createMany({
        data: custodyMembers.map((asset) => {
          const kitLink = asset.kit
            ? wrapLinkForNote(
                `/kits/${asset.kit.id}`,
                stripMarkdocDelimiters(asset.kit.name)
              )
            : "**Unknown Kit**";
          const count = formatUnitCount(asset, inheritedQtyFor(asset));
          const custodyPhrase = count ? `custody of ${count}` : "custody";
          return {
            content: `${actor} granted ${custodianDisplay} ${custodyPhrase} via kit assignment ${kitLink}.`,
            type: "UPDATE",
            userId,
            assetId: asset.id,
          };
        }),
      });

      await recordEvents(
        custodyMembers.map((asset) => ({
          organizationId,
          actorUserId: userId,
          action: "CUSTODY_ASSIGNED",
          entityType: "ASSET",
          entityId: asset.id,
          assetId: asset.id,
          kitId: asset.kit?.id ?? undefined,
          teamMemberId: custodianId,
          targetUserId: custodianTeamMember?.user?.id ?? undefined,
          meta: {
            viaKit: true,
            ...assetQtyMeta(asset, inheritedQtyFor(asset)),
          },
        })),
        tx
      );
    }, LONG_TRANSACTION_OPTIONS);
  } catch (cause) {
    const message =
      cause instanceof ShelfError
        ? cause.message
        : "Something went wrong while bulk checking out kits.";

    throw new ShelfError({
      cause,
      message,
      additionalData: {
        kitIds,
        organizationId,
        userId,
        custodianId,
        custodianName,
      },
      label,
    });
  }
}

export async function bulkReleaseKitCustody({
  kitIds,
  organizationId,
  userId,
  custodyAssign,
  currentSearchParams,
  allowedTeamMemberIds,
}: {
  kitIds: Kit["id"][];
  organizationId: Kit["organizationId"];
  userId: User["id"];
  custodyAssign: RoleAccess["custody"]["assign"];
  currentSearchParams?: string | null;
  allowedTeamMemberIds: AllowedCustodianFilterIds;
}) {
  try {
    const where: Prisma.KitWhereInput = kitIds.includes(ALL_SELECTED_KEY)
      ? getKitsWhereInput({
          organizationId,
          currentSearchParams,
          allowedTeamMemberIds,
        })
      : { id: { in: kitIds }, organizationId };

    const [kitRows, user] = await Promise.all([
      db.kit.findMany({
        where,
        select: {
          id: true,
          name: true,
          status: true,
          custody: {
            select: { id: true, custodian: { include: { user: true } } },
          },
          assetKits: {
            where: { asset: { archivedAt: null } },
            select: {
              asset: {
                select: {
                  id: true,
                  status: true,
                  title: true,
                  type: true,
                  unitOfMeasure: true,
                  custody: { select: { id: true } },
                },
              },
            },
          },
        },
      }),
      getUserByID(userId, {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          displayName: true,
        } satisfies Prisma.UserSelect,
      }),
    ]);

    const kits = kitRows.map((kit) => ({
      ...kit,
      assets: (kit.assetKits ?? []).map((ak) => ({
        ...ak.asset,
        kit: { id: kit.id, name: kit.name },
      })),
    }));

    if (custodyAssign === "self") {
      const someoneElsesCustody = kits.some(
        (kit) => kit.custody?.custodian?.userId !== userId
      );

      if (someoneElsesCustody) {
        throw new ShelfError({
          cause: null,
          title: "Action not allowed",
          message: "Self user can release custody of themselves only.",
          additionalData: { userId, kitIds },
          label,
          status: 403,
          shouldBeCaptured: false,
        });
      }
    }

    if (kits.length === 0) {
      throw new ShelfError({
        cause: null,
        message:
          "None of the selected kits are available to release. Please refresh and try again.",
        label,
        status: 400,
        shouldBeCaptured: false,
      });
    }

    const custodianByKitId = new Map(
      kits.map((kit) => [kit.id, kit.custody?.custodian])
    );

    const allKitsInCustody = kits.every((kit) => kit.status === "IN_CUSTODY");
    if (!allKitsInCustody) {
      throw new ShelfError({
        cause: null,
        message:
          "There are some kits which are not in custody. Please make sure you are only selecting kits in custody to release them.",
        label,
      });
    }

    const allAssetsOfAllKits = kits.flatMap((kit) => kit.assets);

    return await db.$transaction(async (tx) => {
      const kitCustodyRows = await tx.kitCustody.findMany({
        where: { kitId: { in: kits.map((kit) => kit.id) } },
        select: { id: true, kitId: true, custodianId: true },
      });
      const releasedCustodyRows =
        kitCustodyRows.length > 0
          ? await tx.custody.findMany({
              where: {
                kitCustodyId: { in: kitCustodyRows.map((kc) => kc.id) },
              },
              select: {
                assetId: true,
                teamMemberId: true,
                kitCustodyId: true,
                quantity: true,
              },
            })
          : [];

      const kitIdByKitCustodyId = new Map(
        kitCustodyRows.map((kc) => [kc.id, kc.kitId])
      );

      const assetById = new Map(allAssetsOfAllKits.map((a) => [a.id, a]));
      const releasedQtyByAssetId = new Map(
        releasedCustodyRows.map((row) => [row.assetId, row.quantity])
      );

      if (releasedCustodyRows.length > 0) {
        await recordEvents(
          releasedCustodyRows.map((row) => {
            const asset = assetById.get(row.assetId);
            const kitId = row.kitCustodyId
              ? kitIdByKitCustodyId.get(row.kitCustodyId)
              : undefined;
            return {
              organizationId,
              actorUserId: userId,
              action: "CUSTODY_RELEASED" as const,
              entityType: "ASSET" as const,
              entityId: row.assetId,
              assetId: row.assetId,
              kitId,
              teamMemberId: row.teamMemberId,
              targetUserId: kitId
                ? custodianByKitId.get(kitId)?.user?.id ?? undefined
                : undefined,
              meta: {
                viaKit: true,
                ...(asset ? assetQtyMeta(asset, row.quantity) : {}),
              },
            };
          }),
          tx
        );
      }

      await tx.kitCustody.deleteMany({
        where: {
          kitId: { in: kits.map((kit) => kit.id) },
        },
      });

      await tx.kit.updateMany({
        where: { id: { in: kits.map((kit) => kit.id) } },
        data: { status: KitStatus.AVAILABLE },
      });

      const allAssetIds = allAssetsOfAllKits.map((asset) => asset.id);
      const stillCustodied = await tx.custody.findMany({
        where: { assetId: { in: allAssetIds } },
        select: { assetId: true },
      });
      const stillCustodiedIds = new Set(stillCustodied.map((c) => c.assetId));
      const assetsToFlipAvailable = allAssetIds.filter(
        (id) => !stillCustodiedIds.has(id)
      );
      await releaseAssetsToAvailableUnlessCheckedOut(
        tx,
        assetsToFlipAvailable,
        organizationId
      );

      const actor = wrapUserLinkForNote({ ...user, id: userId });
      await tx.note.createMany({
        data: allAssetsOfAllKits.map((asset) => {
          const kitLink = asset.kit
            ? wrapLinkForNote(`/kits/${asset.kit.id}`, asset.kit.name.trim())
            : "**Unknown Kit**";
          const custodian = asset.kit
            ? custodianByKitId.get(asset.kit.id)
            : undefined;
          const custodianDisplay = custodian
            ? wrapCustodianForNote({ teamMember: custodian })
            : "**Unknown Custodian**";
          const count = formatUnitCount(
            asset,
            releasedQtyByAssetId.get(asset.id)
          );
          const custodyPhrase = count ? `custody of ${count}` : "custody";
          return {
            content: `${actor} released ${custodianDisplay}'s ${custodyPhrase} via kit assignment ${kitLink}.`,
            type: "UPDATE",
            userId,
            assetId: asset.id,
          };
        }),
      });
    });
  } catch (cause) {
    const message =
      cause instanceof ShelfError
        ? cause.message
        : "Something went wrong while bulk releasing kits.";

    throw new ShelfError({
      cause,
      message,
      additionalData: { kitIds, organizationId, userId },
      label,
    });
  }
}

export async function createKitsIfNotExists({
  data,
  userId,
  organizationId,
}: {
  data: CreateAssetFromContentImportPayload[];
  userId: User["id"];
  organizationId: Organization["id"];
}): Promise<Record<string, Kit>> {
  try {
    const kitNames = Array.from(
      new Set(
        data
          .map((asset) => asset.kit?.trim())
          .filter((kit): kit is string => !!kit)
      )
    );

    if (kitNames.length === 0) {
      return {};
    }

    const kits = new Map<string, Kit>();
    for (const kit of kitNames) {
      const existingKit = await db.kit.findFirst({
        where: {
          name: { equals: kit, mode: "insensitive" },
          organizationId,
        },
      });

      if (!existingKit) {
        const newKit = await db.kit.create({
          data: {
            name: kit.trim(),
            createdBy: {
              connect: {
                id: userId,
              },
            },
            organization: {
              connect: {
                id: organizationId,
              },
            },
          },
        });
        kits.set(kit, newKit);
      } else {
        kits.set(kit, existingKit);
      }
    }

    return Object.fromEntries(Array.from(kits));
  } catch (cause) {
    throw new ShelfError({
      cause,
      message:
        "Something went wrong while creating kits. Seems like some of the location data in your import file is invalid. Please check and try again.",
      additionalData: { userId, organizationId },
      label,
      shouldBeCaptured: false,
    });
  }
}

export type KitQrCodeTxClient = {
  kit: {
    update: (args: {
      where: { id: string; organizationId: string };
      data: { qrCodes: { set?: { id: string }[]; connect?: { id: string } } };
    }) => Promise<Kit>;
  };
};

export async function updateKitQrCode(
  {
    kitId,
    newQrId,
    organizationId,
  }: {
    organizationId: string;
    kitId: string;
    newQrId: string;
  },
  tx?: KitQrCodeTxClient
) {
  try {
    const client = tx ?? db;

    await client.kit
      .update({
        where: { id: kitId, organizationId },
        data: {
          qrCodes: {
            set: [],
          },
        },
      })
      .catch((cause) => {
        throw new ShelfError({
          cause,
          message: "Couldn't disconnect existing codes",
          label,
          additionalData: { kitId, organizationId, newQrId },
        });
      });

    return await client.kit
      .update({
        where: { id: kitId, organizationId },
        data: {
          qrCodes: {
            connect: { id: newQrId },
          },
        },
      })
      .catch((cause) => {
        throw new ShelfError({
          cause,
          message: "Couldn't connect the new QR code",
          label,
          additionalData: { kitId, organizationId, newQrId },
        });
      });
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: "Something went wrong while updating kit QR code",
      label,
      additionalData: { kitId, organizationId, newQrId },
    });
  }
}

export async function relinkKitQrCode({
  qrId,
  kitId,
  organizationId,
  userId,
}: {
  qrId: Qr["id"];
  kitId: Kit["id"];
  organizationId: Organization["id"];
  userId: User["id"];
}) {
  const [qr, kit] = await Promise.all([
    getQr({ id: qrId }),
    db.kit.findFirst({
      where: { id: kitId, organizationId },
      select: { qrCodes: { select: { id: true } } },
    }),
  ]);

  if (!kit) {
    throw new ShelfError({
      cause: null,
      message: "Kit not found.",
      label,
      additionalData: { kitId, organizationId, qrId },
      status: 404,
      shouldBeCaptured: false,
    });
  }

  if (qr.organizationId && qr.organizationId !== organizationId) {
    throw new ShelfError({
      cause: null,
      title: "QR not valid.",
      message: "This QR code does not belong to your organization",
      label,
      status: 403,
      shouldBeCaptured: false,
    });
  }

  if (qr.assetId) {
    throw new ShelfError({
      cause: null,
      title: "QR already linked.",
      message:
        "You cannot link to this code because its already linked to another asset. Delete the other asset to free up the code and try again.",
      label,
      status: 403,
      shouldBeCaptured: false,
    });
  }

  if (qr.kitId && qr.kitId !== kitId) {
    throw new ShelfError({
      cause: null,
      title: "QR already linked.",
      message:
        "You cannot link to this code because its already linked to another kit. Delete the other kit to free up the code and try again.",
      label,
      status: 403,
      shouldBeCaptured: false,
    });
  }

  const oldQrCode = kit.qrCodes[0];

  await db.$transaction(async (tx) => {
    try {
      await tx.qr.update({
        where: {
          id: qr.id,
          organizationId: qr.organizationId,
          assetId: null,
          kitId: qr.kitId,
        },
        data: { organizationId, userId },
      });
    } catch (updateCause) {
      if (isNotFoundError(updateCause)) {
        throw new ShelfError({
          cause: null,
          title: "QR already linked.",
          message:
            "This QR code was claimed or linked by someone else while you were linking it. Refresh and try again.",
          additionalData: { qrId, kitId, organizationId },
          label,
          status: 403,
          shouldBeCaptured: false,
        });
      }
      throw updateCause;
    }

    await updateKitQrCode(
      {
        kitId,
        newQrId: qr.id,
        organizationId,
      },
      tx
    );
  });

  return {
    oldQrCodeId: oldQrCode?.id,
    newQrId: qr.id,
  };
}

export async function getAvailableKitAssetForBooking(
  kitIds: Kit["id"][],
  organizationId: string
): Promise<string[]> {
  try {
    const selectedKits = await db.kit.findMany({
      where: { id: { in: kitIds }, organizationId },
      select: {
        assetKits: {
          select: { asset: { select: { id: true, status: true } } },
        },
      },
    });

    const allAssets = selectedKits.flatMap((kit) =>
      (kit.assetKits ?? []).map((ak) => ak.asset)
    );

    return allAssets.map((asset) => asset.id);
  } catch (cause: any) {
    throw new ShelfError({
      cause: cause,
      message:
        cause?.message ||
        "Something went wrong while getting available assets.",
      label: "Assets",
    });
  }
}

function kitMemberMoveOrigin<TLoc extends { id: string; name: string }>(
  asset: {
    type: AssetType;
    assetLocations?: Array<{ location?: TLoc | null }>;
  },
  kitLocation: TLoc | null
): TLoc | null {
  return asset.type === AssetType.QUANTITY_TRACKED
    ? kitLocation
    : getPrimaryLocation(asset);
}

async function cascadeKitLocationToAssets(
  {
    kitIds,
    newLocationId,
    organizationId,
    assetIds,
  }: {
    kitIds: Array<Kit["id"]>;
    newLocationId: string;
    organizationId: Organization["id"];
    assetIds?: Array<Asset["id"]>;
  },
  tx: KitLocationTxClient
): Promise<Set<string>> {
  if (kitIds.length === 0 || assetIds?.length === 0) return new Set();

  const memberScope = {
    kitId: { in: kitIds },
    ...(assetIds ? { assetId: { in: assetIds } } : {}),
  };

  await tx.assetLocation.deleteMany({
    where: { assetKit: memberScope },
  });

  const assetKits = await tx.assetKit.findMany({
    where: { ...memberScope, asset: { archivedAt: null } },
    select: {
      id: true,
      assetId: true,
      quantity: true,
      asset: { select: { type: true } },
    },
  });
  if (assetKits.length === 0) return new Set();

  const qtyTracked = assetKits.filter(
    (ak) => ak.asset.type === AssetType.QUANTITY_TRACKED
  );
  const individualAssetIds = [
    ...new Set(
      assetKits
        .filter((ak) => ak.asset.type !== AssetType.QUANTITY_TRACKED)
        .map((ak) => ak.assetId)
    ),
  ];

  if (individualAssetIds.length > 0) {
    await tx.assetLocation.deleteMany({
      where: { assetId: { in: individualAssetIds }, assetKitId: null },
    });
    await tx.assetLocation.createMany({
      data: individualAssetIds.map((assetId) => ({
        assetId,
        locationId: newLocationId,
        organizationId,
        quantity: 1,
        assetKitId: null,
      })),
    });
  }

  if (qtyTracked.length > 0) {
    await tx.assetLocation.createMany({
      data: qtyTracked.map((ak) => ({
        assetId: ak.assetId,
        locationId: newLocationId,
        organizationId,
        quantity: ak.quantity,
        assetKitId: ak.id,
      })),
    });
  }

  return new Set(assetKits.map((ak) => ak.assetId));
}

export async function updateKitLocation({
  id,
  organizationId,
  currentLocationId,
  newLocationId,
  userId,
}: {
  id: Kit["id"];
  organizationId: Kit["organizationId"];
  currentLocationId: Kit["locationId"];
  newLocationId: Kit["locationId"];
  userId?: User["id"];
}) {
  try {
    const kitRow = await db.kit.findUnique({
      where: { id, organizationId },
      select: {
        id: true,
        name: true,
        location: { select: { id: true, name: true } },
        assetKits: {
          select: {
            quantity: true,
            asset: {
              select: {
                id: true,
                title: true,
                type: true,
                quantity: true,
                unitOfMeasure: true,
                assetLocations: {
                  select: { location: { select: { id: true, name: true } } },
                },
              },
            },
          },
        },
      },
    });

    if (!kitRow) {
      throw new ShelfError({
        cause: null,
        message: "Kit not found",
        label,
        shouldBeCaptured: false,
        status: 404,
      });
    }

    const kit = {
      ...kitRow,
      assets: (kitRow.assetKits ?? []).map((ak) => ({
        ...ak.asset,
        kitQuantity: ak.quantity,
      })),
    };

    const assetIds = kit.assets.map((asset) => asset.id);

    if (newLocationId) {
      const assetsWithLocationChange = kit.assets.filter(
        (asset) => (getPrimaryLocation(asset)?.id ?? null) !== newLocationId
      );

      let cascadedAssetIds = new Set<string>();

      await db.$transaction(async (tx) => {
        await assertLocationBelongsToOrg(
          { locationId: newLocationId, organizationId },
          tx
        );
        await tx.location.update({
          where: { id: newLocationId },
          data: {
            kits: {
              connect: { id },
            },
          },
        });

        if (assetIds.length > 0) {
          cascadedAssetIds = await cascadeKitLocationToAssets(
            { kitIds: [id], newLocationId, organizationId },
            tx
          );
        }

        const cascadedAssetsForEvents = assetsWithLocationChange.filter(
          (asset) => cascadedAssetIds.has(asset.id)
        );

        if (userId && cascadedAssetsForEvents.length > 0) {
          await recordEvents(
            cascadedAssetsForEvents.map((asset) => ({
              organizationId,
              actorUserId: userId,
              action: "ASSET_LOCATION_CHANGED" as const,
              entityType: "ASSET" as const,
              entityId: asset.id,
              assetId: asset.id,
              kitId: id,
              locationId: newLocationId,
              field: "locationId",
              fromValue: getPrimaryLocation(asset)?.id ?? null,
              toValue: newLocationId,
              meta: { viaKit: true, ...assetQtyMeta(asset, asset.kitQuantity) },
            })),
            tx
          );
        }
      });

      const cascadedAssetsForNotes = assetsWithLocationChange.filter((asset) =>
        cascadedAssetIds.has(asset.id)
      );
      if (userId && cascadedAssetIds.size > 0) {
        const user = await getUserByID(userId, {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            displayName: true,
          } satisfies Prisma.UserSelect,
        });
        const location = await db.location.findFirst({
          where: { id: newLocationId, organizationId },
          select: { name: true, id: true },
        });

        await Promise.all(
          cascadedAssetsForNotes.map((asset) =>
            createNote({
              content: getKitLocationUpdateNoteContent({
                currentLocation: getPrimaryLocation(asset),
                newLocation: location,
                userId,
                firstName: user?.firstName ?? "",
                lastName: user?.lastName ?? "",
                isRemoving: false,
                type: asset.type,
                unitOfMeasure: asset.unitOfMeasure,
                quantity: asset.kitQuantity,
              }),
              type: "UPDATE",
              userId,
              assetId: asset.id,
              organizationId,
            })
          )
        );
        await createAssetLocationMoveNotes({
          moves: kit.assets
            .filter((asset) => cascadedAssetIds.has(asset.id))
            .map((asset) => ({
              asset,
              from: kitMemberMoveOrigin(asset, kit.location ?? null),
              to: location,
              quantity: asset.kitQuantity,
            })),
          actor: { ...user, id: userId },
        });
      }
    } else if (!newLocationId && currentLocationId) {
      const assetsWithLocationChange = kit.assets.filter(
        (asset) => getPrimaryLocation(asset)?.id === currentLocationId
      );

      let unplacedAssetIds = new Set<string>();

      await db.$transaction(async (tx) => {
        await assertLocationBelongsToOrg(
          { locationId: currentLocationId, organizationId },
          tx
        );
        await tx.location.update({
          where: { id: currentLocationId },
          data: {
            kits: {
              disconnect: { id },
            },
          },
        });

        if (assetIds.length > 0) {
          unplacedAssetIds = new Set(
            (
              await tx.assetLocation.findMany({
                where: { assetKit: { kitId: id } },
                select: { assetId: true },
              })
            ).map((row) => row.assetId)
          );
          await tx.assetLocation.deleteMany({
            where: { assetKit: { kitId: id } },
          });
        }

        const unplacedAssetsForEvents = assetsWithLocationChange.filter(
          (asset) => unplacedAssetIds.has(asset.id)
        );

        if (userId && unplacedAssetsForEvents.length > 0) {
          await recordEvents(
            unplacedAssetsForEvents.map((asset) => ({
              organizationId,
              actorUserId: userId,
              action: "ASSET_LOCATION_CHANGED" as const,
              entityType: "ASSET" as const,
              entityId: asset.id,
              assetId: asset.id,
              kitId: id,
              field: "locationId",
              fromValue: currentLocationId,
              toValue: null,
              meta: { viaKit: true, ...assetQtyMeta(asset, asset.kitQuantity) },
            })),
            tx
          );
        }
      });

      const unplacedAssetsForNotes = kit.assets.filter((asset) =>
        unplacedAssetIds.has(asset.id)
      );
      if (userId && unplacedAssetsForNotes.length > 0) {
        const user = await getUserByID(userId, {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            displayName: true,
          } satisfies Prisma.UserSelect,
        });
        const currentLocation = await db.location.findFirst({
          where: { id: currentLocationId, organizationId },
          select: { name: true, id: true },
        });

        await Promise.all(
          unplacedAssetsForNotes.map((asset) =>
            createNote({
              content: getKitLocationUpdateNoteContent({
                currentLocation: getPrimaryLocation(asset) ?? currentLocation,
                newLocation: null,
                userId,
                firstName: user?.firstName ?? "",
                lastName: user?.lastName ?? "",
                isRemoving: true,
                type: asset.type,
                unitOfMeasure: asset.unitOfMeasure,
                quantity: asset.kitQuantity,
              }),
              type: "UPDATE",
              userId,
              assetId: asset.id,
              organizationId,
            })
          )
        );
        await createAssetLocationMoveNotes({
          moves: unplacedAssetsForNotes.map((asset) => ({
            asset,
            from: kit.location ?? currentLocation,
            to: null,
            quantity: asset.kitQuantity,
          })),
          actor: { ...user, id: userId },
        });
      }
    }

    return await db.kit.findUnique({
      where: { id, organizationId },
    });
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: "Something went wrong while updating kit location",
      label,
    });
  }
}

export async function bulkUpdateKitLocation({
  kitIds,
  organizationId,
  newLocationId,
  currentSearchParams,
  userId,
}: {
  kitIds: Array<Kit["id"]>;
  organizationId: Kit["organizationId"];
  newLocationId: Kit["locationId"];
  currentSearchParams?: string | null;
  userId: User["id"];
}) {
  try {
    const where: Prisma.KitWhereInput = kitIds.includes(ALL_SELECTED_KEY)
      ? getKitsWhereInput({
          organizationId,
          currentSearchParams,
          allowedTeamMemberIds: "all",
        })
      : { id: { in: kitIds }, organizationId };

    const kitsWithAssetsRows = await db.kit.findMany({
      where,
      select: {
        id: true,
        name: true,
        locationId: true,
        location: { select: { id: true, name: true } },
        assetKits: {
          select: {
            quantity: true,
            asset: {
              select: {
                id: true,
                title: true,
                type: true,
                quantity: true,
                unitOfMeasure: true,
                assetLocations: {
                  select: { location: { select: { id: true, name: true } } },
                },
              },
            },
          },
        },
      },
    });

    const kitsWithAssets = kitsWithAssetsRows.map((kit) => ({
      ...kit,
      assets: (kit.assetKits ?? []).map((ak) => ({
        ...ak.asset,
        kitQuantity: ak.quantity,
      })),
    }));

    const actualKitIds = kitsWithAssets.map((kit) => kit.id);
    const allAssets = kitsWithAssets.flatMap((kit) => kit.assets);
    const kitIdByAssetId = new Map<string, string>();
    for (const kit of kitsWithAssets) {
      for (const asset of kit.assets) {
        kitIdByAssetId.set(asset.id, kit.id);
      }
    }

    if (
      newLocationId &&
      newLocationId.trim() !== "" &&
      actualKitIds.length > 0
    ) {
      const assetsWithLocationChange = allAssets.filter(
        (asset) => (getPrimaryLocation(asset)?.id ?? null) !== newLocationId
      );

      let cascadedAssetIds = new Set<string>();

      await db.$transaction(async (tx) => {
        await assertLocationBelongsToOrg(
          { locationId: newLocationId, organizationId },
          tx
        );
        await tx.location.update({
          where: { id: newLocationId },
          data: {
            kits: {
              connect: actualKitIds.map((id) => ({ id })),
            },
          },
        });

        if (allAssets.length > 0) {
          cascadedAssetIds = await cascadeKitLocationToAssets(
            { kitIds: actualKitIds, newLocationId, organizationId },
            tx
          );
        }

        const cascadedAssetsForEvents = assetsWithLocationChange.filter(
          (asset) => cascadedAssetIds.has(asset.id)
        );

        if (cascadedAssetsForEvents.length > 0) {
          await recordEvents(
            cascadedAssetsForEvents.map((asset) => ({
              organizationId,
              actorUserId: userId,
              action: "ASSET_LOCATION_CHANGED" as const,
              entityType: "ASSET" as const,
              entityId: asset.id,
              assetId: asset.id,
              kitId: kitIdByAssetId.get(asset.id),
              locationId: newLocationId,
              field: "locationId",
              fromValue: getPrimaryLocation(asset)?.id ?? null,
              toValue: newLocationId,
              meta: { viaKit: true, ...assetQtyMeta(asset, asset.kitQuantity) },
            })),
            tx
          );
        }
      });

      const cascadedAssetsForNotes = assetsWithLocationChange.filter((asset) =>
        cascadedAssetIds.has(asset.id)
      );
      if (cascadedAssetIds.size > 0) {
        const user = await getUserByID(userId, {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            displayName: true,
          } satisfies Prisma.UserSelect,
        });
        const location = await db.location.findFirst({
          where: { id: newLocationId, organizationId },
          select: { name: true, id: true },
        });

        await Promise.all(
          cascadedAssetsForNotes.map((asset) =>
            createNote({
              content: getKitLocationUpdateNoteContent({
                currentLocation: getPrimaryLocation(asset),
                newLocation: location,
                userId,
                firstName: user?.firstName ?? "",
                lastName: user?.lastName ?? "",
                isRemoving: false,
                type: asset.type,
                unitOfMeasure: asset.unitOfMeasure,
                quantity: asset.kitQuantity,
              }),
              type: "UPDATE",
              userId,
              assetId: asset.id,
              organizationId,
            })
          )
        );
        await createAssetLocationMoveNotes({
          moves: kitsWithAssets.flatMap((kit) =>
            kit.assets
              .filter((asset) => cascadedAssetIds.has(asset.id))
              .map((asset) => ({
                asset,
                from: kitMemberMoveOrigin(asset, kit.location),
                to: location,
                quantity: asset.kitQuantity,
              }))
          ),
          actor: { ...user, id: userId },
        });
      }
    } else {
      const assetsWithLocationChange = allAssets.filter(
        (asset) => getPrimaryLocation(asset)?.id
      );

      let unplacedAssetIds = new Set<string>();

      await db.$transaction(async (tx) => {
        await tx.kit.updateMany({
          where,
          data: { locationId: null },
        });

        if (allAssets.length > 0) {
          unplacedAssetIds = new Set(
            (
              await tx.assetLocation.findMany({
                where: { assetKit: { kitId: { in: actualKitIds } } },
                select: { assetId: true },
              })
            ).map((row) => row.assetId)
          );
          await tx.assetLocation.deleteMany({
            where: { assetKit: { kitId: { in: actualKitIds } } },
          });
        }

        const unplacedAssetsForEvents = assetsWithLocationChange.filter(
          (asset) => unplacedAssetIds.has(asset.id)
        );

        if (unplacedAssetsForEvents.length > 0) {
          await recordEvents(
            unplacedAssetsForEvents.map((asset) => ({
              organizationId,
              actorUserId: userId,
              action: "ASSET_LOCATION_CHANGED" as const,
              entityType: "ASSET" as const,
              entityId: asset.id,
              assetId: asset.id,
              kitId: kitIdByAssetId.get(asset.id),
              field: "locationId",
              fromValue: getPrimaryLocation(asset)!.id,
              toValue: null,
              meta: { viaKit: true, ...assetQtyMeta(asset, asset.kitQuantity) },
            })),
            tx
          );
        }
      });

      const unplacedAssetsForNotes = allAssets.filter((asset) =>
        unplacedAssetIds.has(asset.id)
      );
      if (unplacedAssetsForNotes.length > 0) {
        const user = await getUserByID(userId, {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            displayName: true,
          } satisfies Prisma.UserSelect,
        });

        await Promise.all(
          unplacedAssetsForNotes.map((asset) =>
            createNote({
              content: getKitLocationUpdateNoteContent({
                currentLocation: getPrimaryLocation(asset),
                newLocation: null,
                userId,
                firstName: user?.firstName ?? "",
                lastName: user?.lastName ?? "",
                isRemoving: true,
                type: asset.type,
                unitOfMeasure: asset.unitOfMeasure,
                quantity: asset.kitQuantity,
              }),
              type: "UPDATE",
              userId,
              assetId: asset.id,
              organizationId,
            })
          )
        );
        await createAssetLocationMoveNotes({
          moves: kitsWithAssets.flatMap((kit) =>
            kit.assets
              .filter((asset) => unplacedAssetIds.has(asset.id))
              .map((asset) => ({
                asset,
                from: kit.location,
                to: null,
                quantity: asset.kitQuantity,
              }))
          ),
          actor: { ...user, id: userId },
        });
      }
    }

    const userForNote = await getUserByID(userId, {
      select: {
        id: true,
        firstName: true,
        lastName: true,
        displayName: true,
      } satisfies Prisma.UserSelect,
    });
    const userLink = wrapUserLinkForNote({ ...userForNote, id: userId });

    if (newLocationId && newLocationId.trim() !== "") {
      const location = await db.location.findFirst({
        where: { id: newLocationId, organizationId },
        select: { id: true, name: true },
      });

      if (location) {
        const locLink = wrapLinkForNote(
          `/locations/${location.id}`,
          location.name
        );

        const actuallyMovedKits = kitsWithAssets.filter(
          (k) => k.locationId !== newLocationId
        );

        if (actuallyMovedKits.length > 0) {
          const kitData = actuallyMovedKits.map((k) => ({
            id: k.id,
            name: k.name,
          }));
          const kitMarkup = wrapKitsWithDataForNote(kitData, "added");
          await createSystemLocationNote({
            locationId: location.id,
            content: `${userLink} added ${kitMarkup} to ${locLink}.`,
            userId,
          });
        }

        const byPrevLoc = new Map<
          string,
          { name: string; kits: Array<{ id: string; name: string }> }
        >();
        for (const kit of actuallyMovedKits) {
          if (!kit.locationId || kit.locationId === newLocationId) continue;
          const prevLocName = kit.location?.name ?? "Unknown location";
          const prevLocId = kit.locationId;
          const existing = byPrevLoc.get(prevLocId);
          if (existing) {
            existing.kits.push({ id: kit.id, name: kit.name });
          } else {
            byPrevLoc.set(prevLocId, {
              name: prevLocName,
              kits: [{ id: kit.id, name: kit.name }],
            });
          }
        }
        for (const [locId, { name, kits }] of byPrevLoc) {
          const prevLocLink = wrapLinkForNote(`/locations/${locId}`, name);
          const kitMarkup = wrapKitsWithDataForNote(kits, "removed");
          const movedTo = ` Moved to ${locLink}.`;
          await createSystemLocationNote({
            locationId: locId,
            content: `${userLink} removed ${kitMarkup} from ${prevLocLink}.${movedTo}`,
            userId,
          });
        }
      }
    } else {
      const byPrevLoc = new Map<
        string,
        { name: string; kits: Array<{ id: string; name: string }> }
      >();
      for (const kit of kitsWithAssets) {
        if (!kit.locationId) continue;
        const prevLocName = kit.location?.name ?? "Unknown location";
        const existing = byPrevLoc.get(kit.locationId);
        if (existing) {
          existing.kits.push({ id: kit.id, name: kit.name });
        } else {
          byPrevLoc.set(kit.locationId, {
            name: prevLocName,
            kits: [{ id: kit.id, name: kit.name }],
          });
        }
      }
      for (const [locId, { name, kits }] of byPrevLoc) {
        const prevLocLink = wrapLinkForNote(`/locations/${locId}`, name);
        const kitMarkup = wrapKitsWithDataForNote(kits, "removed");
        await createSystemLocationNote({
          locationId: locId,
          content: `${userLink} removed ${kitMarkup} from ${prevLocLink}.`,
          userId,
        });
      }
    }

    return { count: actualKitIds.length };
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: "Something went wrong while updating kit location",
      label,
    });
  }
}

export async function updateKitAssets({
  kitId,
  organizationId,
  userId,
  assetIds,
  assetQuantities = {},
  request,
  addOnly = false,
}: {
  kitId: Kit["id"];
  organizationId: Organization["id"];
  userId: User["id"];
  assetIds: Asset["id"][];
  assetQuantities?: Record<Asset["id"], number>;
  request: Request;
  addOnly?: boolean;
}) {
  try {
    const user = await getUserByID(userId, {
      select: {
        id: true,
        firstName: true,
        lastName: true,
        displayName: true,
      } satisfies Prisma.UserSelect,
    });
    const actor = wrapUserLinkForNote({ ...user, id: userId });

    const kitWithRelations = await db.kit
      .findUniqueOrThrow({
        where: { id: kitId, organizationId },
        include: {
          location: { select: { id: true, name: true } },
          assetKits: {
            select: {
              id: true,
              kitId: true,
              quantity: true,
              asset: {
                select: {
                  id: true,
                  title: true,
                  type: true,
                  unitOfMeasure: true,
                  archivedAt: true,
                  assetKits: { select: { kitId: true } },
                  bookingAssets: {
                    include: {
                      booking: { select: { id: true, status: true } },
                    },
                  },
                },
              },
            },
          },
          custody: {
            select: {
              id: true,
              custodian: {
                select: {
                  id: true,
                  name: true,
                  user: {
                    select: {
                      id: true,
                      email: true,
                      firstName: true,
                      lastName: true,
                      displayName: true,
                      profilePicture: true,
                    },
                  },
                },
              },
            },
          },
        },
      })
      .catch((cause) => {
        throw new ShelfError({
          cause,
          message: "Kit not found",
          additionalData: { kitId, userId, organizationId },
          status: 404,
          label: "Kit",
          shouldBeCaptured: !isNotFoundError(cause),
        });
      });

    const kit = {
      ...kitWithRelations,
      assets: (kitWithRelations.assetKits ?? []).map((ak) => ({
        ...ak.asset,
        kitQuantity: ak.quantity,
      })),
    };

    const kitCustodianDisplay = kit.custody?.custodian
      ? wrapCustodianForNote({ teamMember: kit.custody.custodian })
      : undefined;

    const removedAssets = kit.assets.filter(
      (asset) => !assetIds.includes(asset.id)
    );

    const hasSelectedAll = assetIds.includes(ALL_SELECTED_KEY);
    if (hasSelectedAll) {
      const searchParams = getCurrentSearchParams(request);
      const assetsWhere = await getAssetListWhereForSelectAll({
        organizationId,
        currentSearchParams: searchParams.toString(),
        allowedTeamMemberIds: [],
        custodySearchScope: "all",
        bookableScope: null,
        locationIdsOverride: undefined,
        honorArchivedView: false,
        honorLowStockFilter: false,
      });

      const allAssets = await db.asset.findMany({
        where: assetsWhere,
        select: { id: true },
      });
      const kitAssets = kit.assets.map((asset) => asset.id);
      const removedAssetsIds = removedAssets.map((asset) => asset.id);

      assetIds = [
        ...new Set([
          ...allAssets.map((asset) => asset.id),
          ...kitAssets.filter((asset) => !removedAssetsIds.includes(asset)),
        ]),
      ];
    }

    const allAssetsForKit = await db.asset
      .findMany({
        where: { id: { in: assetIds }, organizationId },
        select: {
          id: true,
          title: true,
          type: true,
          quantity: true,
          unitOfMeasure: true,
          assetKits: {
            select: {
              kitId: true,
              quantity: true,
              kit: { select: { id: true, name: true } },
            },
          },
          custody: true,
          assetLocations: {
            select: { location: { select: { id: true, name: true } } },
          },
        },
      })
      .catch((cause) => {
        throw new ShelfError({
          cause,
          message:
            "Something went wrong while fetching the assets. Please try again or contact support.",
          additionalData: { assetIds, userId, kitId },
          label: "Kit",
        });
      });

    const newlyAddedAssets = allAssetsForKit.filter(
      (asset) =>
        !kit.assets.some((existingAsset) => existingAsset.id === asset.id)
    );

    const sourceKitByAssetId = new Map(
      newlyAddedAssets.flatMap((asset) => {
        const sourceKit = getKitAnAssetLeaves(asset, kit.id);
        return sourceKit ? [[asset.id, sourceKit] as const] : [];
      })
    );

    const addedAssetKitQuantity = (asset: {
      id: string;
      type: AssetType;
      quantity: number | null;
    }): number =>
      asset.type === AssetType.QUANTITY_TRACKED
        ? Math.max(1, assetQuantities[asset.id] ?? asset.quantity ?? 1)
        : 1;

    type QtyChangedAsset = {
      id: string;
      title: string;
      previousQuantity: number;
      newQuantity: number;
    };
    const qtyChangedAssets: QtyChangedAsset[] = (
      addOnly ? [] : allAssetsForKit
    ).flatMap((asset) => {
      const currentPivot = asset.assetKits.find((ak) => ak.kitId === kit.id);
      if (!currentPivot) return [];

      const submitted = assetQuantities[asset.id];
      if (submitted == null) return [];

      const newQty =
        asset.type === AssetType.INDIVIDUAL ? 1 : Math.max(0, submitted);
      if (newQty === currentPivot.quantity) return [];

      if (newQty <= 0) return [];

      return [
        {
          id: asset.id,
          title: asset.title,
          previousQuantity: currentPivot.quantity,
          newQuantity: newQty,
        },
      ];
    });

    const archiveGuardAssetIds = [
      ...newlyAddedAssets.map((asset) => asset.id),
      ...qtyChangedAssets.map((asset) => asset.id),
    ];
    await assertAssetsAreNotArchived({
      assetIds: archiveGuardAssetIds,
      organizationId,
      actorUserId: userId,
    });

    const oversubscribed: Array<{
      assetId: string;
      title: string;
      submitted: number;
      max: number;
    }> = [];

    const peakReservedByAsset = await getPeakReservedUnitsByAsset({
      assetIds: allAssetsForKit
        .filter((asset) => asset.type === AssetType.QUANTITY_TRACKED)
        .map((asset) => asset.id),
      organizationId,
      tx: db,
    });

    const assetsToMeasure = addOnly ? newlyAddedAssets : allAssetsForKit;

    for (const asset of assetsToMeasure) {
      if (asset.type !== AssetType.QUANTITY_TRACKED) continue;
      const submitted = assetQuantities[asset.id];
      if (submitted == null) continue;

      const totalQty = asset.quantity ?? 0;
      const currentInThisKit =
        asset.assetKits.find((ak) => ak.kitId === kit.id)?.quantity ?? 0;
      const otherKitsQty = asset.assetKits
        .filter((ak) => ak.kitId !== kit.id)
        .reduce((sum, ak) => sum + (ak.quantity ?? 0), 0);
      const operatorOnlyCustody = (asset.custody ?? [])
        .filter((c) => c.kitCustodyId == null)
        .reduce((sum, c) => sum + (c.quantity ?? 0), 0);
      const occupyingBooked = peakReservedByAsset.get(asset.id) ?? 0;

      const { maxAllowedForThisKit: max } = computeKitClaimablePool({
        totalQuantity: totalQty,
        currentInThisKit,
        otherKitsQuantity: otherKitsQty,
        operatorCustodyQuantity: operatorOnlyCustody,
        occupyingBookedQuantity: occupyingBooked,
      });

      if (submitted > max) {
        oversubscribed.push({
          assetId: asset.id,
          title: asset.title,
          submitted,
          max,
        });
      }
    }
    if (oversubscribed.length > 0) {
      const detail = oversubscribed
        .map((o) => `${o.title} (requested ${o.submitted}, max ${o.max})`)
        .join("; ");
      throw new ShelfError({
        cause: null,
        title: "Quantity exceeds available pool",
        message: `Submitted quantity exceeds the strict-available pool for: ${detail}.`,
        additionalData: {
          kitId,
          userId,
          organizationId,
          oversubscribed,
        },
        label: "Kit",
        status: 400,
        shouldBeCaptured: false,
      });
    }

    const isSomeAssetInCustody = newlyAddedAssets.some(
      (asset) =>
        asset.type !== AssetType.QUANTITY_TRACKED &&
        hasCustody(asset.custody) &&
        asset.assetKits[0]?.kitId !== kit.id
    );
    const assetsInCustodyError = () =>
      new ShelfError({
        cause: null,
        message:
          "Cannot add assets that are already in custody to a kit. Please release custody of assets to allow them to be added to a kit.",
        additionalData: { userId, kitId },
        label: "Kit",
        shouldBeCaptured: false,
        status: 400,
      });
    if (isSomeAssetInCustody) {
      throw assetsInCustodyError();
    }

    const thisKitAssetKitIds = new Set(
      kitWithRelations.assetKits.map((ak) => ak.id)
    );
    const kitBookings = [
      ...new Map(
        kit.assets
          .flatMap((asset) => asset.bookingAssets)
          .filter(
            (ba) =>
              ba.assetKitId != null && thisKitAssetKitIds.has(ba.assetKitId)
          )
          .map((ba) => [ba.booking.id, ba.booking] as const)
      ).values(),
    ];

    let detachmentImpact: Awaited<
      ReturnType<typeof fetchAssetKitDetachmentImpact>
    > = [];

    let locationCascadedAssetIds = new Set<string>();

    await db.$transaction(async (tx) => {
      await lockAssetsForArchiveGuard(tx, archiveGuardAssetIds, organizationId);
      await assertAssetsAreNotArchived(
        { assetIds: archiveGuardAssetIds, organizationId, actorUserId: userId },
        tx
      );

      if (!addOnly && removedAssets.length > 0) {
        const aksToDelete = await tx.assetKit.findMany({
          where: {
            kitId: kit.id,
            assetId: { in: removedAssets.map(({ id }) => id) },
          },
          select: { id: true },
        });
        const aksToDeleteIds = aksToDelete.map((ak: { id: string }) => ak.id);
        await removeKitSlicesFromPlanningBookings(tx, aksToDeleteIds, {
          actorUserId: userId,
          organizationId,
        });
        detachmentImpact = detachmentImpact.concat(
          await fetchAssetKitDetachmentImpact(tx, aksToDeleteIds)
        );
        await mergeStandaloneCollisionsForKitDetachment(tx, aksToDeleteIds);
        await preserveKitDrivenPlacements(tx, aksToDeleteIds);
        await tx.assetKit.deleteMany({
          where: {
            kitId: kit.id,
            assetId: { in: removedAssets.map(({ id }) => id) },
          },
        });
      }

      const movedFromOtherKitIds = newlyAddedAssets
        .filter(
          (asset) =>
            asset.type === AssetType.INDIVIDUAL &&
            (asset.assetKits?.length ?? 0) > 0
        )
        .map((asset) => asset.id);
      if (movedFromOtherKitIds.length > 0) {
        const aksToDelete = await tx.assetKit.findMany({
          where: { assetId: { in: movedFromOtherKitIds }, organizationId },
          select: { id: true },
        });
        const aksToDeleteIds = aksToDelete.map((ak: { id: string }) => ak.id);
        await removeKitSlicesFromPlanningBookings(tx, aksToDeleteIds, {
          actorUserId: userId,
          organizationId,
        });
        detachmentImpact = detachmentImpact.concat(
          await fetchAssetKitDetachmentImpact(tx, aksToDeleteIds)
        );
        await mergeStandaloneCollisionsForKitDetachment(tx, aksToDeleteIds);
        await preserveKitDrivenPlacements(tx, aksToDeleteIds);
        await tx.assetKit.deleteMany({
          where: { assetId: { in: movedFromOtherKitIds }, organizationId },
        });
      }

      if (newlyAddedAssets.length > 0) {
        await lockAssetsForKitMembership(
          tx,
          newlyAddedAssets.map((asset) => asset.id),
          organizationId
        );
        await tx.assetKit.createMany({
          data: newlyAddedAssets.map((asset) => ({
            assetId: asset.id,
            kitId: kit.id,
            organizationId,
            quantity: addedAssetKitQuantity(asset),
          })),
        });

        const addedIndividualIds = newlyAddedAssets
          .filter((asset) => asset.type !== AssetType.QUANTITY_TRACKED)
          .map((asset) => asset.id);
        if (addedIndividualIds.length > 0) {
          const heldMember = await tx.custody.findFirst({
            where: {
              assetId: { in: addedIndividualIds },
              asset: { organizationId },
              kitCustodyId: null,
            },
            select: { id: true },
          });
          if (heldMember) {
            throw assetsInCustodyError();
          }
        }
      }

      if (qtyChangedAssets.length > 0) {
        for (const change of qtyChangedAssets) {
          await tx.assetKit.update({
            where: {
              assetId_kitId: { assetId: change.id, kitId: kit.id },
            },
            data: { quantity: change.newQuantity },
          });
          await tx.assetLocation.updateMany({
            where: { assetKit: { kitId: kit.id, assetId: change.id } },
            data: { quantity: change.newQuantity },
          });
        }
      }

      const kitLocationId = kit.locationId;
      if (kitLocationId && newlyAddedAssets.length > 0) {
        locationCascadedAssetIds = await cascadeKitLocationToAssets(
          {
            kitIds: [kit.id],
            newLocationId: kitLocationId,
            organizationId,
            assetIds: newlyAddedAssets.map((asset) => asset.id),
          },
          tx
        );

        const movedAssets = newlyAddedAssets.filter(
          (asset) =>
            locationCascadedAssetIds.has(asset.id) &&
            (getPrimaryLocation(asset)?.id ?? null) !== kitLocationId
        );
        if (movedAssets.length > 0) {
          await recordEvents(
            movedAssets.map((asset) => ({
              organizationId,
              actorUserId: userId,
              action: "ASSET_LOCATION_CHANGED" as const,
              entityType: "ASSET" as const,
              entityId: asset.id,
              assetId: asset.id,
              kitId: kit.id,
              locationId: kitLocationId,
              field: "locationId",
              fromValue: getPrimaryLocation(asset)?.id ?? null,
              toValue: kitLocationId,
              meta: {
                viaKit: true,
                ...assetQtyMeta(asset, addedAssetKitQuantity(asset)),
              },
            })),
            tx
          );
        }
      }

      if (qtyChangedAssets.length > 0) {
        const aksToSync = await tx.assetKit.findMany({
          where: {
            kitId: kit.id,
            assetId: { in: qtyChangedAssets.map((c) => c.id) },
          },
          select: { id: true, assetId: true, quantity: true },
        });
        const newQtyByAk = new Map(
          aksToSync.map((ak: { id: string; assetId: string }) => {
            const change = qtyChangedAssets.find((c) => c.id === ak.assetId);
            return [ak.id, change?.newQuantity ?? null] as const;
          })
        );

        const akIdsWithNewQty = [...newQtyByAk.entries()]
          .filter(([, q]) => q != null)
          .map(([id]) => id);
        if (akIdsWithNewQty.length > 0) {
          const drivenRows = await tx.bookingAsset.findMany({
            where: { assetKitId: { in: akIdsWithNewQty } },
            select: {
              id: true,
              assetKitId: true,
              asset: { select: { title: true } },
              booking: { select: { name: true } },
            },
          });
          if (drivenRows.length > 0) {
            const checkedInByRow = new Map<string, number>();
            const logSums = await tx.consumptionLog.groupBy({
              by: ["bookingAssetId"],
              where: {
                bookingAssetId: {
                  in: drivenRows.map((r: { id: string }) => r.id),
                },
                category: { in: ["RETURN", "CONSUME", "LOSS", "DAMAGE"] },
              },
              _sum: { quantity: true },
            });
            for (const g of logSums as Array<{
              bookingAssetId: string | null;
              _sum: { quantity: number | null };
            }>) {
              if (g.bookingAssetId) {
                checkedInByRow.set(g.bookingAssetId, g._sum.quantity ?? 0);
              }
            }
            const violations = drivenRows.flatMap(
              (row: {
                id: string;
                assetKitId: string | null;
                asset: { title: string };
                booking: { name: string };
              }) => {
                const newQty = row.assetKitId
                  ? newQtyByAk.get(row.assetKitId)
                  : null;
                const checkedIn = checkedInByRow.get(row.id) ?? 0;
                return newQty != null && newQty < checkedIn
                  ? [
                      `"${row.asset.title}" on booking "${row.booking.name}" (${checkedIn} already checked in)`,
                    ]
                  : [];
              }
            );
            if (violations.length > 0) {
              throw new ShelfError({
                cause: null,
                status: 400,
                label,
                message: `Cannot reduce kit quantity below units already checked in: ${violations.join(
                  "; "
                )}. Check in fewer units or choose a higher quantity.`,
                shouldBeCaptured: false,
              });
            }
          }
        }

        for (const [akId, newQty] of newQtyByAk) {
          if (newQty == null) continue;
          await tx.bookingAsset.updateMany({
            where: { assetKitId: akId },
            data: { quantity: newQty },
          });
        }

      }
    });

    await emitAssetKitDetachmentNotes({
      impact: detachmentImpact,
      actor: { ...user, id: userId },
      organizationId,
    });

    const newlyAddedAssetsForNotes = newlyAddedAssets.map((asset) => ({
      id: asset.id,
      title: asset.title,
      type: asset.type,
      unitOfMeasure: asset.unitOfMeasure,
      quantity: addedAssetKitQuantity(asset),
      kit: sourceKitByAssetId.get(asset.id) ?? null,
    }));
    const removedAssetsForNotes = (addOnly ? [] : removedAssets).map(
      (asset) => ({
        id: asset.id,
        title: asset.title,
        type: asset.type,
        unitOfMeasure: asset.unitOfMeasure,
        quantity: asset.kitQuantity,
        kit: { id: kit.id, name: kit.name },
      })
    );

    await createBulkKitChangeNotes({
      kit,
      organizationId,
      newlyAddedAssets: newlyAddedAssetsForNotes,
      removedAssets: removedAssetsForNotes,
      userId,
    });

    const locationMovedAssets = newlyAddedAssets.filter(
      (asset) =>
        locationCascadedAssetIds.has(asset.id) &&
        (getPrimaryLocation(asset)?.id ?? null) !== kit.locationId
    );
    if (locationCascadedAssetIds.size > 0 && kit.location) {
      await Promise.all(
        locationMovedAssets.map((asset) =>
          createNote({
            content: getKitLocationUpdateNoteContent({
              currentLocation: getPrimaryLocation(asset),
              newLocation: kit.location,
              userId,
              firstName: user?.firstName ?? "",
              lastName: user?.lastName ?? "",
              isRemoving: false,
              type: asset.type,
              unitOfMeasure: asset.unitOfMeasure,
              quantity: addedAssetKitQuantity(asset),
            }),
            type: "UPDATE",
            userId,
            assetId: asset.id,
            organizationId,
          })
        )
      );
      await createAssetLocationMoveNotes({
        moves: newlyAddedAssets
          .filter((asset) => locationCascadedAssetIds.has(asset.id))
          .map((asset) => ({
            asset,
            from: kitMemberMoveOrigin(asset, null),
            to: kit.location,
            quantity: addedAssetKitQuantity(asset),
          })),
        actor: { ...user, id: userId },
      });
    }

    const kitChangeEvents: Parameters<typeof recordEvents>[0] = [
      ...newlyAddedAssets.map((asset) => ({
        organizationId,
        actorUserId: userId,
        action: "ASSET_KIT_CHANGED" as const,
        entityType: "ASSET" as const,
        entityId: asset.id,
        assetId: asset.id,
        kitId: kit.id,
        field: "kitId",
        fromValue: sourceKitByAssetId.get(asset.id)?.id ?? null,
        toValue: kit.id,
        meta: { ...assetQtyMeta(asset, addedAssetKitQuantity(asset)) },
      })),
      ...(addOnly ? [] : removedAssets).map((asset) => ({
        organizationId,
        actorUserId: userId,
        action: "ASSET_KIT_CHANGED" as const,
        entityType: "ASSET" as const,
        entityId: asset.id,
        assetId: asset.id,
        kitId: kit.id,
        field: "kitId",
        fromValue: kit.id,
        toValue: null,
        meta: { ...assetQtyMeta(asset, asset.kitQuantity) },
      })),
    ];
    if (kitChangeEvents.length > 0) {
      await recordEvents(kitChangeEvents);
    }

    const assetsToInheritStatus = newlyAddedAssets.filter(
      (asset) => !hasCustody(asset.custody)
    );

    if (
      kit.custody &&
      kit.custody.id &&
      kit.custody.custodian.id &&
      assetsToInheritStatus.length > 0
    ) {
      const kitCustodyId = kit.custody.id;
      const teamMemberId = kit.custody.custodian.id;

      const inheritedRows = await db.$transaction(async (tx) => {
        const inheritData = await buildKitCustodyInheritData({
          tx,
          kitId: kit.id,
          kitCustodyId,
          teamMemberId,
          assetIds: assetsToInheritStatus.map((a) => a.id),
        });

        if (inheritData.length === 0) return [];

        await tx.custody.createMany({ data: inheritData });

        const inheritedIds = inheritData.map((row) => row.assetId);
        await setCustodyDrivenAssetStatus(
          tx,
          inheritedIds,
          organizationId,
          AssetStatus.IN_CUSTODY
        );

        await recordEvents(
          inheritData.map((row) => ({
            organizationId,
            actorUserId: userId,
            action: "CUSTODY_ASSIGNED" as const,
            entityType: "ASSET" as const,
            entityId: row.assetId,
            assetId: row.assetId,
            kitId: kit.id,
            teamMemberId,
            targetUserId: kit.custody?.custodian?.user?.id ?? undefined,
            meta: { viaKit: true, quantity: row.quantity },
          })),
          tx
        );
        return inheritData.map((row) => ({
          assetId: row.assetId,
          quantity: row.quantity,
        }));
      });

      if (inheritedRows.length > 0) {
        const custodianDisplay = kitCustodianDisplay ?? "**Unknown Custodian**";
        const assetById = new Map(allAssetsForKit.map((a) => [a.id, a]));
        const grantNoteData = inheritedRows.map((row) => {
          const asset = assetById.get(row.assetId);
          const count = asset ? formatUnitCount(asset, row.quantity) : null;
          const custodyPhrase = count ? `custody of ${count}` : "custody";
          return {
            content: `${actor} granted ${custodianDisplay} ${custodyPhrase}.`,
            type: NoteType.UPDATE,
            userId,
            assetId: row.assetId,
          };
        });
        await db.note.createMany({ data: grantNoteData });
      }
    }

    if (
      kit.custody &&
      kit.custody.id &&
      kit.custody.custodian.id &&
      qtyChangedAssets.length > 0
    ) {
      const kitCustodyId = kit.custody.id;
      const targetUserId = kit.custody.custodian.user?.id ?? undefined;
      const teamMemberId = kit.custody.custodian.id;

      await db.$transaction(async (tx) => {
        const existingRows = await tx.custody.findMany({
          where: {
            assetId: { in: qtyChangedAssets.map((c) => c.id) },
            kitCustodyId,
          },
          select: { id: true, assetId: true, quantity: true },
        });
        const existingByAssetId = new Map(
          existingRows.map((r) => [r.assetId, r])
        );

        const events: Parameters<typeof recordEvents>[0] = [];
        for (const change of qtyChangedAssets) {
          const existing = existingByAssetId.get(change.id);
          if (!existing) continue;

          const delta = change.newQuantity - existing.quantity;
          if (delta === 0) continue;

          await tx.custody.update({
            where: { id: existing.id },
            data: { quantity: change.newQuantity },
          });

          events.push({
            organizationId,
            actorUserId: userId,
            action: delta > 0 ? "CUSTODY_ASSIGNED" : "CUSTODY_RELEASED",
            entityType: "ASSET" as const,
            entityId: change.id,
            assetId: change.id,
            kitId: kit.id,
            teamMemberId,
            targetUserId,
            meta: { viaKit: true, quantity: Math.abs(delta) },
          });
        }

        if (events.length > 0) {
          await recordEvents(events, tx);
        }
      });
    }

    const removedCustodyMembers = removedAssets.filter(
      (asset) => !asset.archivedAt
    );
    if (
      !addOnly &&
      removedCustodyMembers.length &&
      kit.custody?.id &&
      kit.custody.custodian.id
    ) {
      const custodianDisplay = kitCustodianDisplay ?? "**Unknown Custodian**";
      const assetIds = removedCustodyMembers.map((a) => a.id);
      const kitCustodyId = kit.custody.id;

      const assetById = new Map(removedCustodyMembers.map((a) => [a.id, a]));
      const releasedQtyByAssetId = new Map<string, number | null>();

      await db.$transaction(async (tx) => {
        const removedKitCustodyRows = await tx.custody.findMany({
          where: { assetId: { in: assetIds }, kitCustodyId },
          select: { assetId: true, teamMemberId: true, quantity: true },
        });

        if (removedKitCustodyRows.length > 0) {
          for (const row of removedKitCustodyRows) {
            releasedQtyByAssetId.set(row.assetId, row.quantity);
          }
          await recordEvents(
            removedKitCustodyRows.map((row) => {
              const asset = assetById.get(row.assetId);
              return {
                organizationId,
                actorUserId: userId,
                action: "CUSTODY_RELEASED" as const,
                entityType: "ASSET" as const,
                entityId: row.assetId,
                assetId: row.assetId,
                kitId: kit.id,
                teamMemberId: row.teamMemberId,
                targetUserId: kit.custody?.custodian?.user?.id ?? undefined,
                meta: {
                  viaKit: true,
                  ...(asset ? assetQtyMeta(asset, row.quantity) : {}),
                },
              };
            }),
            tx
          );
        }

        await tx.custody.deleteMany({
          where: { assetId: { in: assetIds }, kitCustodyId },
        });

        const stillCustodied = await tx.custody.findMany({
          where: { assetId: { in: assetIds } },
          select: { assetId: true },
        });
        const stillCustodiedIds = new Set(stillCustodied.map((c) => c.assetId));
        const assetsToFlipAvailable = assetIds.filter(
          (id) => !stillCustodiedIds.has(id)
        );
        await releaseAssetsToAvailableUnlessCheckedOut(
          tx,
          assetsToFlipAvailable,
          organizationId
        );
      });

      const releaseNoteData = removedCustodyMembers.map((asset) => {
        const count = formatUnitCount(
          asset,
          releasedQtyByAssetId.get(asset.id)
        );
        const custodyPhrase = count ? `custody of ${count}` : "custody";
        return {
          content: `${actor} released ${custodianDisplay}'s ${custodyPhrase}.`,
          type: NoteType.UPDATE,
          userId,
          assetId: asset.id,
        };
      });
      if (releaseNoteData.length > 0) {
        await db.note.createMany({ data: releaseNoteData });
      }
    }

    const bookingsToUpdate = kitBookings.filter(
      (b) =>
        b.status === "DRAFT" ||
        b.status === "RESERVED" ||
        b.status === "ONGOING" ||
        b.status === "OVERDUE"
    );

    if (bookingsToUpdate?.length) {
      const newAssetIds = newlyAddedAssets.map((a) => a.id);
      const newAssetKits =
        newAssetIds.length > 0
          ? await db.assetKit.findMany({
              where: { kitId: kit.id, assetId: { in: newAssetIds } },
              select: { id: true, assetId: true, quantity: true },
            })
          : [];
      const akByAssetId = new Map(newAssetKits.map((ak) => [ak.assetId, ak]));

      const buildPropagatedEvents = (
        bookings: typeof bookingsToUpdate,
        assets: typeof newlyAddedAssets
      ) =>
        bookings.flatMap((booking) =>
          assets.flatMap((asset) => {
            const ak = akByAssetId.get(asset.id);
            if (!ak) return [];
            return [
              {
                organizationId,
                actorUserId: userId,
                action: "BOOKING_ASSETS_ADDED" as const,
                entityType: "BOOKING" as const,
                entityId: booking.id,
                bookingId: booking.id,
                assetId: asset.id,
                kitId: kit.id,
                meta: assetQtyMeta(asset, ak.quantity),
              },
            ];
          })
        );

      if (newlyAddedAssets.length > 0) {
        await db.$transaction(async (tx) => {
          const candidateBookingIds = bookingsToUpdate
            .filter((b) => b.status === "ONGOING" || b.status === "OVERDUE")
            .map((b) => b.id)
            .sort();

          const liveBookingIds: string[] = [];
          for (const bookingId of candidateBookingIds) {
            const currentStatus = await lockBookingForStatusCheck(
              tx,
              bookingId,
              organizationId
            );
            if (
              currentStatus === BookingStatus.ONGOING ||
              currentStatus === BookingStatus.OVERDUE
            ) {
              liveBookingIds.push(bookingId);
            }
          }

          const newAssetIds = newlyAddedAssets.map((a) => a.id);
          await lockAssetsForArchiveGuard(tx, newAssetIds, organizationId);
          const archivedSinceIds = new Set(
            (
              await tx.asset.findMany({
                where: {
                  id: { in: newAssetIds },
                  organizationId,
                  archivedAt: { not: null },
                },
                select: { id: true },
              })
            ).map((a) => a.id)
          );
          const assetsToPropagate = newlyAddedAssets.filter(
            (a) => !archivedSinceIds.has(a.id)
          );

          const liveBookingIdSet = new Set(liveBookingIds);
          const bookingsReceivingRows = bookingsToUpdate.filter(
            (b) =>
              b.status === BookingStatus.DRAFT ||
              b.status === BookingStatus.RESERVED ||
              liveBookingIdSet.has(b.id)
          );

          for (const booking of bookingsReceivingRows) {
            await tx.bookingAsset.createMany({
              data: assetsToPropagate.map((a) => {
                const ak = akByAssetId.get(a.id);
                return {
                  bookingId: booking.id,
                  assetId: a.id,
                  quantity: ak?.quantity ?? 1,
                  assetKitId: ak?.id ?? null,
                  sourceKitId: ak ? kit.id : null,
                };
              }),
              skipDuplicates: true,
            });
          }

          const propagatedEvents = buildPropagatedEvents(
            bookingsReceivingRows,
            assetsToPropagate
          );
          if (propagatedEvents.length > 0) {
            await recordEvents(propagatedEvents, tx);
          }

          if (liveBookingIds.length > 0) {
            const preExistingAssetKitIds = [...thisKitAssetKitIds];

            const priorSlices =
              preExistingAssetKitIds.length > 0
                ? await tx.bookingAsset.findMany({
                    where: {
                      bookingId: { in: liveBookingIds },
                      assetKitId: { in: preExistingAssetKitIds },
                    },
                    select: {
                      bookingId: true,
                      checkedOutAt: true,
                      checkedInAt: true,
                    },
                  })
                : [];

            const eligibleBookingIds = liveBookingIds.filter((bookingId) => {
              const slices = priorSlices.filter(
                (s) => s.bookingId === bookingId
              );
              if (slices.length === 0) return false;
              if (slices.some((s) => !s.checkedOutAt)) return false;
              return slices.some((s) => !s.checkedInAt);
            });

            if (eligibleBookingIds.length > 0) {
              const stampable = assetsToPropagate.flatMap((a) => {
                const ak = akByAssetId.get(a.id);
                return ak
                  ? [
                      {
                        assetId: a.id,
                        assetKitId: ak.id,
                        quantity: ak.quantity ?? 1,
                      },
                    ]
                  : [];
              });

              if (stampable.length > 0) {
                await tx.asset.updateMany({
                  where: {
                    id: { in: stampable.map((s) => s.assetId) },
                    organizationId,
                  },
                  data: { status: AssetStatus.CHECKED_OUT },
                });

                await tx.bookingAsset.updateMany({
                  where: {
                    bookingId: { in: eligibleBookingIds },
                    assetKitId: { in: stampable.map((s) => s.assetKitId) },
                  },
                  data: { checkedOutAt: new Date(), checkedOutById: userId },
                });

                const assetKitIdsByQuantity = new Map<number, string[]>();
                for (const s of stampable) {
                  const ids = assetKitIdsByQuantity.get(s.quantity);
                  if (ids) {
                    ids.push(s.assetKitId);
                  } else {
                    assetKitIdsByQuantity.set(s.quantity, [s.assetKitId]);
                  }
                }
                const departingKitSlices = await tx.bookingAsset.findMany({
                  where: {
                    bookingId: { in: eligibleBookingIds },
                    assetKitId: { in: stampable.map((s) => s.assetKitId) },
                  },
                  select: { id: true },
                });
                await recordCheckoutSourceLocations(tx, {
                  organizationId,
                  sliceIds: departingKitSlices.map((slice) => slice.id),
                });

                for (const [quantity, assetKitIds] of assetKitIdsByQuantity) {
                  await tx.bookingAsset.updateMany({
                    where: {
                      bookingId: { in: eligibleBookingIds },
                      assetKitId: { in: assetKitIds },
                    },
                    data: { checkedOutQuantity: quantity },
                  });
                }
              }
            }
          }
        });
      }

    }

    return kit;
  } catch (cause) {
    throwIfAssetQuantityOverAllocation(cause, {
      label,
      additionalData: { kitId, assetIds },
    });

    const isShelfError = isLikeShelfError(cause);

    throw new ShelfError({
      cause,
      message: isShelfError
        ? cause.message
        : "Something went wrong while updating kit assets.",
      label,
      additionalData: { kitId, assetIds },
    });
  }
}

export async function bulkRemoveAssetsFromKits({
  assetIds,
  organizationId,
  userId,
  request,
  currentSearchParams,
  settings,
  lastAuditDateAccess,
  bookableScope,
}: {
  assetIds: Asset["id"][];
  organizationId: Organization["id"];
  userId: User["id"];
  request: Request;
  currentSearchParams: string | null | undefined;
  settings: AssetIndexSettings;
  lastAuditDateAccess: LastAuditDateAccess;
  bookableScope: BookableListScope | null;
}) {
  try {
    const user = await getUserByID(userId, {
      select: {
        id: true,
        firstName: true,
        lastName: true,
        displayName: true,
      } satisfies Prisma.UserSelect,
    });
    const actor = wrapUserLinkForNote({ ...user, id: userId });

    const { timeZone } = await resolveUserFormatPrefsById(
      userId,
      getClientHint(request)
    );
    const resolvedIds = await resolveAssetIdsForBulkOperation({
      assetIds,
      organizationId,
      currentSearchParams,
      settings,
      timeZone,
      allowedTeamMemberIds: "all",
      custodySearchScope: "all",
      lastAuditDateAccess,
      bookableScope,
    });

    const assetRows = await db.asset.findMany({
      where: { id: { in: resolvedIds }, organizationId },
      select: {
        id: true,
        title: true,
        type: true,
        unitOfMeasure: true,
        assetKits: {
          select: {
            quantity: true,
            kit: {
              select: {
                id: true,
                name: true,
                custody: { select: { id: true } },
              },
            },
          },
        },
        custody: {
          select: {
            id: true,
            teamMemberId: true,
            kitCustodyId: true,
            quantity: true,
            custodian: {
              select: {
                id: true,
                name: true,
                user: {
                  select: {
                    id: true,
                    firstName: true,
                    lastName: true,
                    displayName: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    const assets = assetRows.map((asset) => ({
      ...asset,
      kit: asset.assetKits?.[0]?.kit ?? null,
      kitQuantity: asset.assetKits?.[0]?.quantity ?? null,
    }));

    let bulkDetachmentImpact: Awaited<
      ReturnType<typeof fetchAssetKitDetachmentImpact>
    > = [];

    const removedFromKitCount = await db.$transaction(async (tx) => {
      const assetsWhoseKitsInCustody = assets.filter(
        (asset) => !!asset.kit?.custody && hasCustody(asset.custody)
      );

      const kitAllocatedCustodyToDelete = assetsWhoseKitsInCustody.flatMap(
        (asset) => {
          const kitCustodyId = asset.kit?.custody?.id;
          if (!kitCustodyId) return [];
          return (asset.custody ?? [])
            .filter((c) => c.kitCustodyId === kitCustodyId)
            .map((c) => ({
              custodyId: c.id,
              assetId: asset.id,
              kitId: asset.kit?.id,
              teamMemberId: c.teamMemberId,
              targetUserId: c.custodian?.user?.id,
              quantity: c.quantity,
            }));
        }
      );

      const assetById = new Map(assets.map((a) => [a.id, a]));
      const releasedQtyByAssetId = new Map(
        kitAllocatedCustodyToDelete.map((row) => [row.assetId, row.quantity])
      );

      if (kitAllocatedCustodyToDelete.length > 0) {
        await recordEvents(
          kitAllocatedCustodyToDelete.map((row) => {
            const asset = assetById.get(row.assetId);
            return {
              organizationId,
              actorUserId: userId,
              action: "CUSTODY_RELEASED" as const,
              entityType: "ASSET" as const,
              entityId: row.assetId,
              assetId: row.assetId,
              kitId: row.kitId ?? undefined,
              teamMemberId: row.teamMemberId,
              targetUserId: row.targetUserId ?? undefined,
              meta: {
                viaKit: true,
                ...(asset ? assetQtyMeta(asset, row.quantity) : {}),
              },
            };
          }),
          tx
        );

        await tx.custody.deleteMany({
          where: {
            id: { in: kitAllocatedCustodyToDelete.map((r) => r.custodyId) },
          },
        });
      }

      const allRemovedAssetIds = assets.map((a) => a.id);
      const stillCustodied = await tx.custody.findMany({
        where: { assetId: { in: allRemovedAssetIds } },
        select: { assetId: true },
      });
      const stillCustodiedIds = new Set(stillCustodied.map((c) => c.assetId));
      const assetsToFlipAvailable = allRemovedAssetIds.filter(
        (id) => !stillCustodiedIds.has(id)
      );

      const aksToDelete = await tx.assetKit.findMany({
        where: {
          assetId: { in: allRemovedAssetIds },
          organizationId,
        },
        select: { id: true },
      });
      const aksToDeleteIds = aksToDelete.map((ak: { id: string }) => ak.id);

      await removeKitSlicesFromPlanningBookings(tx, aksToDeleteIds, {
        actorUserId: userId,
        organizationId,
      });
      bulkDetachmentImpact = bulkDetachmentImpact.concat(
        await fetchAssetKitDetachmentImpact(tx, aksToDeleteIds)
      );

      await mergeStandaloneCollisionsForKitDetachment(tx, aksToDeleteIds);
      await preserveKitDrivenPlacements(tx, aksToDeleteIds);
      await tx.assetKit.deleteMany({
        where: {
          assetId: { in: allRemovedAssetIds },
          organizationId,
        },
      });
      await releaseAssetsToAvailableUnlessCheckedOut(
        tx,
        assetsToFlipAvailable,
        organizationId
      );

      if (assetsWhoseKitsInCustody.length > 0) {
        await tx.note.createMany({
          data: assetsWhoseKitsInCustody.map((asset) => {
            const primaryCustody = getPrimaryCustody(asset.custody);
            const custodianDisplay = primaryCustody?.custodian
              ? wrapCustodianForNote({
                  teamMember: primaryCustody.custodian,
                })
              : "**Unknown Custodian**";
            const count = formatUnitCount(
              asset,
              releasedQtyByAssetId.get(asset.id)
            );
            const custodyPhrase = count ? `custody of ${count}` : "custody";
            return {
              content: `${actor} released ${custodianDisplay}'s ${custodyPhrase}.`,
              type: "UPDATE",
              userId,
              assetId: asset.id,
            };
          }),
        });
      }

      const assetsRemovedFromKit = assets.filter((asset) => asset.kit);
      if (assetsRemovedFromKit.length > 0) {
        await tx.note.createMany({
          data: assetsRemovedFromKit.map((asset) => {
            const kitLink = wrapLinkForNote(
              `/kits/${asset.kit!.id}`,
              asset.kit!.name.trim()
            );
            const count = formatUnitCount(asset, asset.kitQuantity);
            const content = count
              ? `${actor} removed ${count} from ${kitLink}.`
              : `${actor} removed asset from ${kitLink}.`;
            return {
              content,
              type: "UPDATE",
              userId,
              assetId: asset.id,
            };
          }),
        });
      }

      if (assetsRemovedFromKit.length > 0) {
        await recordEvents(
          assetsRemovedFromKit.map((asset) => ({
            organizationId,
            actorUserId: userId,
            action: "ASSET_KIT_CHANGED" as const,
            entityType: "ASSET" as const,
            entityId: asset.id,
            assetId: asset.id,
            kitId: asset.kit!.id,
            field: "kitId",
            fromValue: asset.kit!.id,
            toValue: null,
            meta: { ...assetQtyMeta(asset, asset.kitQuantity) },
          })),
          tx
        );
      }

      if (assetsWhoseKitsInCustody.length > 0) {
        await recordEvents(
          assetsWhoseKitsInCustody.map((asset) => {
            const primaryCustody = getPrimaryCustody(asset.custody);
            return {
              organizationId,
              actorUserId: userId,
              action: "CUSTODY_RELEASED" as const,
              entityType: "ASSET" as const,
              entityId: asset.id,
              assetId: asset.id,
              kitId: asset.kit?.id,
              teamMemberId: primaryCustody?.custodian?.id,
              targetUserId: primaryCustody?.custodian?.user?.id ?? undefined,
              meta: { viaKit: true },
            };
          }),
          tx
        );
      }

      return assetsRemovedFromKit.length;
    });

    await emitAssetKitDetachmentNotes({
      impact: bulkDetachmentImpact,
      actor: { ...user, id: userId },
      organizationId,
    });

    return { removedFromKitCount };
  } catch (cause) {
    rethrowIfClientError(cause);
    throw new ShelfError({
      cause,
      message: "Failed to bulk remove assets from kits",
      additionalData: { assetIds, organizationId, userId },
      label: "Kit",
    });
  }
}

export async function moveAssetKitUnits(
  args: MoveAssetKitUnitsArgs
): Promise<MoveUnitsResult> {
  const { assetId, organizationId, userId, fromKitId, toKitId, quantity } =
    args;

  if (quantity <= 0) {
    throw new ShelfError({
      cause: null,
      message: "Quantity must be greater than zero.",
      label,
      status: 400,
      shouldBeCaptured: false,
      additionalData: { assetId, quantity },
    });
  }

  if (fromKitId === toKitId) {
    throw new ShelfError({
      cause: null,
      message: "Source and destination kits must be different.",
      label,
      status: 400,
      shouldBeCaptured: false,
      additionalData: { assetId, fromKitId, toKitId },
    });
  }

  try {
    const txResult = await db.$transaction(async (tx) => {
      await assertAssetsBelongToOrg(
        { assetIds: [assetId], organizationId },
        tx
      );

      const [fromKit, toKit] = await Promise.all([
        tx.kit.findFirst({
          where: { id: fromKitId, organizationId },
          select: { id: true, name: true },
        }),
        tx.kit.findFirst({
          where: { id: toKitId, organizationId },
          select: { id: true, name: true, locationId: true },
        }),
      ]);

      if (!fromKit) {
        throw new ShelfError({
          cause: null,
          message:
            "The source kit could not be found in your workspace. Please reload and try again.",
          label,
          status: 400,
          shouldBeCaptured: false,
          additionalData: { organizationId, fromKitId },
        });
      }
      if (!toKit) {
        throw new ShelfError({
          cause: null,
          message:
            "The destination kit could not be found in your workspace. Please reload and try again.",
          label,
          status: 400,
          shouldBeCaptured: false,
          additionalData: { organizationId, toKitId },
        });
      }

      const asset = await lockAssetForQuantityUpdate(
        tx,
        assetId,
        organizationId
      );

      if (asset.organizationId !== organizationId) {
        throw new ShelfError({
          cause: null,
          message: "Asset does not belong to this organization.",
          label,
          status: 403,
          additionalData: { assetId, organizationId },
        });
      }

      if (asset.type !== AssetType.QUANTITY_TRACKED) {
        throw new ShelfError({
          cause: null,
          message: "Split/merge is only available for quantity-tracked assets.",
          label,
          status: 400,
          shouldBeCaptured: false,
          additionalData: { assetId, assetType: asset.type },
        });
      }

      const source = await tx.assetKit.findFirst({
        where: { assetId, kitId: fromKitId },
        select: { id: true, quantity: true },
      });
      if (!source) {
        throw new ShelfError({
          cause: null,
          message: "Asset is not allocated to the source kit.",
          label,
          status: 400,
          shouldBeCaptured: false,
          additionalData: { assetId, fromKitId },
        });
      }

      const unitLabel = (asset.unitOfMeasure ?? "").trim() || "units";
      if (quantity > source.quantity) {
        throw new ShelfError({
          cause: null,
          message: `Only ${source.quantity} ${unitLabel} allocated to ${fromKit.name}.`,
          label,
          status: 400,
          shouldBeCaptured: false,
          additionalData: {
            assetId,
            fromKitId,
            requested: quantity,
            available: source.quantity,
          },
        });
      }

      const activeBookingSlices = await tx.bookingAsset.findMany({
        where: {
          assetId,
          assetKitId: source.id,
          booking: {
            status: {
              in: [
                BookingStatus.DRAFT,
                BookingStatus.RESERVED,
                BookingStatus.ONGOING,
                BookingStatus.OVERDUE,
              ],
            },
          },
        },
        select: {
          bookingId: true,
          quantity: true,
          booking: { select: { name: true, status: true } },
        },
      });

      if (activeBookingSlices.length > 0) {
        const activeBookingsCount = activeBookingSlices.length;
        const plural = activeBookingsCount === 1 ? "" : "s";
        const names = activeBookingSlices.map((s) => s.booking.name);
        const shown = names.slice(0, 3).join(", ");
        const overflow = names.length > 3 ? ", …" : "";
        throw new ShelfError({
          cause: null,
          message: `Cannot move — ${fromKit.name} is currently allocated to ${activeBookingsCount} active booking${plural}: ${shown}${overflow}. Release these bookings first.`,
          label,
          status: 400,
          shouldBeCaptured: false,
          additionalData: {
            assetId,
            fromKitId,
            activeBookings: activeBookingSlices.map((s) => ({
              bookingId: s.bookingId,
              name: s.booking.name,
              status: s.booking.status,
              quantity: s.quantity,
            })),
          },
        });
      }

      const inheritedCustody = await tx.custody.findFirst({
        where: { assetId, kitCustody: { kitId: fromKitId } },
        select: {
          id: true,
          kitCustody: {
            select: { custodian: { select: { name: true } } },
          },
        },
      });
      if (inheritedCustody) {
        const custodianName =
          inheritedCustody.kitCustody?.custodian.name ?? "an operator";
        throw new ShelfError({
          cause: null,
          message: `Cannot move — ${fromKit.name} is currently in ${custodianName}'s custody. Release custody first.`,
          label,
          status: 400,
          shouldBeCaptured: false,
          additionalData: { assetId, fromKitId, custodianName },
        });
      }

      const newSourceQty = source.quantity - quantity;
      const sourceRowDeleted = newSourceQty === 0;
      if (sourceRowDeleted) {
        await preserveKitDrivenPlacements(tx, [source.id]);
        await tx.assetKit.delete({ where: { id: source.id } });
      } else {
        await tx.assetKit.update({
          where: { id: source.id },
          data: { quantity: newSourceQty },
        });
      }

      const dest = await tx.assetKit.upsert({
        where: { assetId_kitId: { assetId, kitId: toKitId } },
        create: {
          assetId,
          kitId: toKitId,
          organizationId,
          quantity,
        },
        update: { quantity: { increment: quantity } },
        select: { id: true, quantity: true },
      });

      if (toKit.locationId) {
        await cascadeKitLocationToAssets(
          {
            kitIds: [toKitId],
            newLocationId: toKit.locationId,
            organizationId,
            assetIds: [assetId],
          },
          tx
        );
      } else {
        await tx.assetLocation.deleteMany({ where: { assetKitId: dest.id } });
      }

      await tx.bookingAsset.updateMany({
        where: {
          assetKitId: dest.id,
          booking: {
            status: {
              in: [
                BookingStatus.DRAFT,
                BookingStatus.RESERVED,
                BookingStatus.ONGOING,
                BookingStatus.OVERDUE,
              ],
            },
          },
        },
        data: { quantity: dest.quantity },
      });

      const moveCorrelationId = crypto.randomUUID();
      await recordEvents(
        [
          {
            organizationId,
            actorUserId: userId,
            action: "ASSET_KIT_CHANGED" as const,
            entityType: "ASSET" as const,
            entityId: assetId,
            assetId,
            kitId: fromKitId,
            field: "kitId",
            fromValue: fromKitId,
            toValue: null,
            meta: {
              quantity,
              moveCorrelationId,
              side: "from" as const,
              fromKitId,
              toKitId,
            },
          },
          {
            organizationId,
            actorUserId: userId,
            action: "ASSET_KIT_CHANGED" as const,
            entityType: "ASSET" as const,
            entityId: assetId,
            assetId,
            kitId: toKitId,
            field: "kitId",
            fromValue: null,
            toValue: toKitId,
            meta: {
              quantity,
              moveCorrelationId,
              side: "to" as const,
              fromKitId,
              toKitId,
            },
          },
        ],
        tx
      );

      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { ...USER_NAME_SELECT },
      });

      return {
        fromQuantity: sourceRowDeleted ? 0 : newSourceQty,
        toQuantity: dest.quantity,
        sourceRowDeleted,
        moveCorrelationId,
        noteContext: {
          user: user ?? { displayName: null },
          assetType: asset.type,
          unitOfMeasure: asset.unitOfMeasure,
          fromKit,
          toKit,
        },
      };
    });

    await createKitMoveNote({
      fromKit: txResult.noteContext.fromKit,
      toKit: txResult.noteContext.toKit,
      user: txResult.noteContext.user,
      assetId,
      userId,
      organizationId,
      type: txResult.noteContext.assetType,
      unitOfMeasure: txResult.noteContext.unitOfMeasure,
      quantity,
    });

    return {
      fromQuantity: txResult.fromQuantity,
      toQuantity: txResult.toQuantity,
      sourceRowDeleted: txResult.sourceRowDeleted,
      moveCorrelationId: txResult.moveCorrelationId,
    };
  } catch (cause) {
    if (isLikeShelfError(cause)) {
      throw cause;
    }
    throw new ShelfError({
      cause,
      message: "Failed to move units between kits",
      additionalData: { assetId, fromKitId, toKitId, quantity, userId },
      label,
    });
  }
}
