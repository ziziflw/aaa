
import type { ConsumptionCategory, Prisma } from "@prisma/client";
import {
  BookingStatus,
  ConsumptionCategory as ConsumptionCategoryEnum,
} from "@prisma/client";
import type { ExtendedPrismaClient } from "~/database/db.server";
import { db } from "~/database/db.server";
import { recordEvent } from "~/modules/activity-event/service.server";
import { assertAssetQuantityNotBelowReservations } from "~/modules/asset/availability-primitives.server";
import {
  bookedOutFromSource,
  custodyFromSource,
  hasMultipleSources,
  isUnplacedSource,
  placedAtSource,
  sourceShortfall,
  unitsLeftAtSource,
} from "~/modules/asset/custody-source";
import type { CustodySourceState } from "~/modules/asset/custody-source";
import {
  createCustodySourceLocationNote,
  loadCustodySources,
} from "~/modules/asset/custody-source.server";
import { assertStockNotBelowManualPlacements } from "~/modules/asset/placement-reconcile.server";
import { createAssetLocationMoveNotes } from "~/modules/location-note/service.server";
import { USER_NAME_SELECT } from "~/modules/user/fields";
import { formatUnitCount } from "~/utils/asset-quantity";
import type { ErrorLabel } from "~/utils/error";
import { ShelfError } from "~/utils/error";
import { Logger } from "~/utils/logger";
import { lockAssetForQuantityUpdate } from "./quantity-lock.server";
import { readStockState, recordStockChanges } from "./stock-ledger.server";

const label: ErrorLabel = "Consumption Log";

type CreateConsumptionLogArgs = {
  assetId: string;
  category: Extract<ConsumptionCategory, "CHECKOUT" | "RETURN">;
  quantity: number;
  userId: string;
  note?: string;
  bookingId?: string;
  bookingAssetId?: string | null;
  custodianId?: string;
  locationId?: string | null;
  tx?: any;
};

export async function createConsumptionLog({
  assetId,
  category,
  quantity,
  userId,
  note,
  bookingId,
  bookingAssetId,
  custodianId,
  locationId,
  tx,
}: CreateConsumptionLogArgs) {
  try {
    if (quantity <= 0) {
      throw new ShelfError({
        cause: null,
        message: "Quantity must be greater than zero.",
        label,
        status: 400,
      });
    }

    const client = tx ?? db;

    return await client.consumptionLog.create({
      data: {
        assetId,
        category,
        quantity,
        userId,
        note: note ?? null,
        bookingId: bookingId ?? null,
        bookingAssetId: bookingAssetId ?? null,
        custodianId: custodianId ?? null,
        locationId: locationId ?? null,
        stockChange: 0,
      },
    });
  } catch (cause) {
    if (cause instanceof ShelfError) {
      throw cause;
    }

    throw new ShelfError({
      cause,
      message:
        "Something went wrong while creating the consumption log. Please try again or contact support.",
      additionalData: { assetId, category, quantity, userId },
      label,
    });
  }
}

type GetConsumptionLogsArgs = {
  assetId: string;
  page?: number;
  perPage?: number;
};

export async function getConsumptionLogs({
  assetId,
  page = 1,
  perPage = 25,
}: GetConsumptionLogsArgs) {
  try {
    const skip = page > 1 ? (page - 1) * perPage : 0;
    const take = perPage >= 1 ? perPage : 25;

    const [logs, totalLogs] = await Promise.all([
      db.consumptionLog.findMany({
        where: { assetId },
        skip,
        take,
        orderBy: { createdAt: "desc" },
        include: {
          performedBy: {
            select: {
              ...USER_NAME_SELECT,
              profilePicture: true,
            },
          },
          custodian: {
            select: { name: true },
          },
          booking: {
            select: { name: true },
          },
        },
      }),
      db.consumptionLog.count({ where: { assetId } }),
    ]);

    return { logs, totalLogs };
  } catch (cause) {
    throw new ShelfError({
      cause,
      message:
        "Something went wrong while fetching consumption logs. Please try again or contact support.",
      additionalData: { assetId, page, perPage },
      label,
    });
  }
}

export type AvailableQuantity = {
  total: number;
  inCustody: number;
  available: number;
};

export type AvailableQuantityClient = Pick<
  ExtendedPrismaClient,
  "asset" | "custody"
>;

export async function computeAvailableQuantity(
  assetId: string,
  client: AvailableQuantityClient = db
): Promise<AvailableQuantity> {
  try {
    const [asset, custodySum] = await Promise.all([
      client.asset.findUniqueOrThrow({
        where: { id: assetId },
        select: { quantity: true },
      }),
      client.custody.aggregate({
        where: { assetId, kitCustodyId: null },
        _sum: { quantity: true },
      }),
    ]);

    const total = asset.quantity ?? 0;
    const inCustody = custodySum._sum.quantity ?? 0;

    return {
      total,
      inCustody,
      available: total - inCustody,
    };
  } catch (cause) {
    throw new ShelfError({
      cause,
      message:
        "Something went wrong while computing available quantity. Please try again or contact support.",
      additionalData: { assetId },
      label,
    });
  }
}

export async function computeBookingAvailableQuantity(
  assetId: string,
  excludeBookingId?: string
): Promise<AvailableQuantity & { reserved: number }> {
  try {
    const { total, inCustody } = await computeAvailableQuantity(assetId);

    const bookingAssetWhere: Prisma.BookingAssetWhereInput = {
      assetId,
      booking: {
        status: {
          in: [
            BookingStatus.RESERVED,
            BookingStatus.ONGOING,
            BookingStatus.OVERDUE,
          ],
        },
      },
    };

    if (excludeBookingId) {
      bookingAssetWhere.bookingId = { not: excludeBookingId };
    }

    const reservedRows = await db.bookingAsset.findMany({
      where: bookingAssetWhere,
      select: { bookingId: true, assetId: true, quantity: true },
    });

    let reserved = 0;

    if (reservedRows.length > 0) {
      const bookingIds = reservedRows.map((r) => r.bookingId);

      const loggedGroups = await db.consumptionLog.groupBy({
        by: ["bookingId"],
        where: {
          assetId,
          bookingId: { in: bookingIds },
          category: {
            in: [
              ConsumptionCategoryEnum.RETURN,
              ConsumptionCategoryEnum.CONSUME,
              ConsumptionCategoryEnum.LOSS,
              ConsumptionCategoryEnum.DAMAGE,
            ],
          },
        },
        _sum: { quantity: true },
      });

      const loggedByBookingId = new Map<string, number>();
      for (const group of loggedGroups) {
        if (group.bookingId) {
          loggedByBookingId.set(group.bookingId, group._sum.quantity ?? 0);
        }
      }

      for (const row of reservedRows) {
        const logged = loggedByBookingId.get(row.bookingId) ?? 0;
        const remaining = Math.max(0, row.quantity - logged);
        reserved += remaining;
      }
    }

    return {
      total,
      inCustody,
      reserved,
      available: total - inCustody - reserved,
    };
  } catch (cause) {
    if (cause instanceof ShelfError) {
      throw cause;
    }

    throw new ShelfError({
      cause,
      message:
        "Something went wrong while computing booking-aware available quantity. Please try again or contact support.",
      additionalData: { assetId, excludeBookingId },
      label,
    });
  }
}

type AdjustQuantityArgs = {
  assetId: string;
  quantity: number;
  category: ConsumptionCategory;
  direction: "add" | "subtract";
  userId: string;
  organizationId: string;
  note?: string;
  locationId?: string | null;
};

export type AdjustmentLocationOutcome = {
  locationId: string | null;
  locationName: string | null;
  multiSource: boolean;
};

export async function adjustQuantity({
  assetId,
  quantity,
  category,
  direction,
  userId,
  organizationId,
  note,
  locationId,
}: AdjustQuantityArgs) {
  try {
    if (quantity <= 0) {
      throw new ShelfError({
        cause: null,
        message: "Quantity must be greater than zero.",
        label,
        status: 400,
      });
    }

    const result = await db.$transaction(async (tx) => {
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

      if (asset.type !== "QUANTITY_TRACKED") {
        throw new ShelfError({
          cause: null,
          message: "Only quantity-tracked assets support quantity adjustments.",
          label,
          status: 400,
          additionalData: { assetId, assetType: asset.type },
        });
      }

      const currentQuantity = asset.quantity ?? 0;

      const atLocationId =
        locationId === undefined || isUnplacedSource(locationId)
          ? null
          : locationId;

      const assertSourceHasRoom = ({
        state,
        locationId: sourceId,
        sourceName,
      }: {
        state: CustodySourceState;
        locationId: string | null;
        sourceName: string | null;
      }) => {
        const left = unitsLeftAtSource(state, sourceId);
        if (quantity <= left) return;
        throw new ShelfError({
          cause: null,
          ...sourceShortfall({
            sourceName,
            placedCount:
              formatUnitCount(asset, placedAtSource(state, sourceId)) ??
              "0 units",
            inCustody: custodyFromSource(state, sourceId),
            onBooking: bookedOutFromSource(state, sourceId),
          }),
          label,
          status: 400,
          additionalData: { assetId, locationId: sourceId, quantity, left },
          shouldBeCaptured: false,
        });
      };
      const sources =
        locationId === undefined
          ? null
          : await loadCustodySources(tx, { assetId, total: currentQuantity });
      const multiSource = sources ? hasMultipleSources(sources.state) : false;
      let atLocationName: string | null = null;
      let existingPlacement: { id: string; quantity: number } | null = null;
      let placementChange: "arrived" | "left" | null = null;

      if (atLocationId) {
        const location = await tx.location.findFirst({
          where: { id: atLocationId, organizationId },
          select: { name: true },
        });
        if (!location) {
          throw new ShelfError({
            cause: null,
            message: "The selected location does not exist in this workspace.",
            label,
            status: 404,
            additionalData: { assetId, locationId: atLocationId },
            shouldBeCaptured: false,
          });
        }
        atLocationName = location.name;

        existingPlacement = await tx.assetLocation.findFirst({
          where: {
            assetId,
            locationId: atLocationId,
            assetKitId: null,
            organizationId,
          },
          select: { id: true, quantity: true },
        });

        if (direction === "subtract" && sources) {
          if (!existingPlacement) {
            throw new ShelfError({
              cause: null,
              message: `${location.name} has no units of this asset.`,
              label,
              status: 400,
              additionalData: { assetId, locationId: atLocationId },
              shouldBeCaptured: false,
            });
          }

          assertSourceHasRoom({
            state: sources.state,
            locationId: atLocationId,
            sourceName: location.name,
          });
        }
      } else if (sources && direction === "subtract") {
        assertSourceHasRoom({
          state: sources.state,
          locationId: null,
          sourceName: null,
        });
      }

      if (direction === "subtract") {
        const custodySum = await tx.custody.aggregate({
          where: { assetId },
          _sum: { quantity: true },
        });
        const inCustody = custodySum._sum.quantity ?? 0;
        const maxRemovable = currentQuantity - inCustody;

        if (quantity > maxRemovable) {
          throw new ShelfError({
            cause: null,
            message:
              inCustody > 0
                ? `Cannot remove ${quantity} units. Only ${maxRemovable} available (${inCustody} currently in custody).`
                : `Cannot remove ${quantity} units. The asset only has ${currentQuantity} total units.`,
            label,
            status: 400,
            additionalData: { assetId, quantity, currentQuantity, inCustody },
          });
        }

        await assertAssetQuantityNotBelowReservations({
          assetId,
          organizationId,
          tx,
          newTotal: currentQuantity - quantity,
          assetTitle: asset.title,
          unitOfMeasure: asset.unitOfMeasure,
        });

        if (!atLocationId) {
          await assertStockNotBelowManualPlacements({
            assetId,
            organizationId,
            tx,
            newTotal: currentQuantity - quantity,
            assetTitle: asset.title,
            unitOfMeasure: asset.unitOfMeasure,
          });
        }
      }

      const newQuantity =
        direction === "add"
          ? currentQuantity + quantity
          : currentQuantity - quantity;

      const stockBefore = await readStockState(tx, {
        assetId,
        organizationId,
      });

      const updatedAsset = await tx.asset.update({
        where: { id: assetId },
        data: { quantity: newQuantity },
      });

      if (atLocationId) {
        if (direction === "add") {
          if (existingPlacement) {
            await tx.assetLocation.update({
              where: { id: existingPlacement.id },
              data: { quantity: existingPlacement.quantity + quantity },
            });
          } else {
            await tx.assetLocation.create({
              data: {
                assetId,
                locationId: atLocationId,
                organizationId,
                quantity,
              },
            });
            await recordEvent(
              {
                organizationId,
                actorUserId: userId,
                action: "ASSET_LOCATION_CHANGED",
                entityType: "ASSET",
                entityId: assetId,
                assetId,
                locationId: atLocationId,
                field: "locationId",
                fromValue: null,
                toValue: atLocationId,
                meta: { quantity },
              },
              tx
            );
            placementChange = "arrived";
          }
        } else if (existingPlacement) {
          const remaining = existingPlacement.quantity - quantity;
          if (remaining <= 0) {
            await tx.assetLocation.delete({
              where: { id: existingPlacement.id },
            });
            await recordEvent(
              {
                organizationId,
                actorUserId: userId,
                action: "ASSET_LOCATION_CHANGED",
                entityType: "ASSET",
                entityId: assetId,
                assetId,
                locationId: atLocationId,
                field: "locationId",
                fromValue: atLocationId,
                toValue: null,
                meta: { quantity },
              },
              tx
            );
            placementChange = "left";
          } else {
            await tx.assetLocation.update({
              where: { id: existingPlacement.id },
              data: { quantity: remaining },
            });
          }
        }
      }

      await recordStockChanges(tx, {
        organizationId,
        userId,
        changes: [
          {
            assetId,
            before: stockBefore,
            events: [
              {
                category,
                change: direction === "add" ? quantity : -quantity,
                locationId: atLocationId,
                note,
              },
            ],
          },
        ],
      });

      await recordEvent(
        {
          organizationId,
          actorUserId: userId,
          action: "ASSET_QUANTITY_CHANGED",
          entityType: "ASSET",
          entityId: assetId,
          assetId,
          field: "quantity",
          fromValue: currentQuantity,
          toValue: newQuantity,
        },
        tx
      );

      return {
        asset: updatedAsset,
        location: {
          locationId: atLocationId,
          locationName: atLocationName,
          multiSource,
        } satisfies AdjustmentLocationOutcome,
        placementChange,
      };
    });

    if (
      result.placementChange &&
      result.location.locationId &&
      !result.location.multiSource
    ) {
      const actor = await db.user
        .findUnique({
          where: { id: userId },
          select: { id: true, ...USER_NAME_SELECT },
        })
        .catch((cause: unknown) => {
          Logger.error(
            new ShelfError({
              cause,
              message:
                "Could not load the user for the location activity line.",
              additionalData: { assetId, userId },
              label,
            })
          );
          return null;
        });
      const at = {
        id: result.location.locationId,
        name: result.location.locationName ?? "",
      };
      if (actor) {
        await createAssetLocationMoveNotes({
          moves: [
            {
              asset: result.asset,
              from: result.placementChange === "left" ? at : null,
              to: result.placementChange === "arrived" ? at : null,
              quantity,
            },
          ],
          actor,
        });
      }
    }

    if (result.location.multiSource && result.location.locationId) {
      await createCustodySourceLocationNote({
        userId,
        asset: result.asset,
        locationId: result.location.locationId,
        locationName: result.location.locationName,
        quantity,
        verb:
          category === "RESTOCK"
            ? "restocked"
            : category === "LOSS"
            ? "lost"
            : direction === "add"
            ? "added"
            : "removed",
      });
    }

    return result;
  } catch (cause) {
    if (cause instanceof ShelfError) {
      throw cause;
    }

    throw new ShelfError({
      cause,
      message:
        "Something went wrong while adjusting the asset quantity. Please try again or contact support.",
      additionalData: {
        assetId,
        quantity,
        category,
        direction,
        organizationId,
      },
      label,
    });
  }
}
