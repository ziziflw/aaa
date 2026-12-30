import type {
  User,
  Location,
  Organization,
  UserOrganization,
  Asset,
  Kit,
} from "@prisma/client";
import { AssetType, BookingStatus, Prisma } from "@prisma/client";
import invariant from "tiny-invariant";
import { db } from "~/database/db.server";
import { getSupabaseAdmin } from "~/integrations/supabase/client";
import type { CustodyRehomeResult } from "~/modules/asset/custody-source.server";
import {
  createCustodyRehomeNote,
  custodyFromLocationWhere,
  getMultiSourcePoolIdsAtLocation,
  loadCustodySourcesForAssets,
  rehomeCustodyForPlacementChanges,
} from "~/modules/asset/custody-source.server";
import { ASSET_MODEL_IMAGE_SELECT } from "~/modules/asset/image-select";
import { lockAssetsForQuantityUpdate } from "~/modules/consumption-log/quantity-lock.server";
import {
  readStockStates,
  recordStockChanges,
} from "~/modules/consumption-log/stock-ledger.server";
import { assetQtyMeta } from "~/utils/asset-quantity";
import {
  DEFAULT_MAX_IMAGE_UPLOAD_SIZE,
  PUBLIC_BUCKET,
} from "~/utils/constants";
import {
  assertBulkDeleteConfirmed,
  assertDeleteConfirmedFor,
} from "~/utils/delete-confirmation.server";
import type { ErrorLabel } from "~/utils/error";
import {
  ShelfError,
  isLikeShelfError,
  isNotFoundError,
  maybeUniqueConstraintViolation,
  rethrowIfClientError,
  throwIfAssetQuantityOverAllocation,
  throwIfIndividualAssetAlreadyPlaced,
} from "~/utils/error";
import { geolocate } from "~/utils/geolocate.server";
import { getRedirectUrlFromRequest } from "~/utils/http";
import { getCurrentSearchParams } from "~/utils/http.server";
import { id } from "~/utils/id/id.server";
import { assertUploadedImageContentType } from "~/utils/image-upload.server";
import { ALL_SELECTED_KEY } from "~/utils/list";
import { Logger } from "~/utils/logger";
import { stripMarkdocDelimiters } from "~/utils/markdoc-sanitize";
import {
  wrapDescriptionForNote,
  wrapLinkForNote,
  wrapNameForNote,
  wrapUserLinkForNote,
} from "~/utils/markdoc-wrappers";
import { assertAssetsAreNotArchived } from "~/utils/org-validation.server";
import {
  getFileUploadPath,
  MAX_PUBLIC_FILES_PER_REMOVE,
  parseFileFormData,
  removePublicFile,
  removePublicFiles,
} from "~/utils/storage.server";
import {
  formatLocationLink,
  buildKitListMarkup,
  LOCATION_SORTING_OPTIONS,
} from "./utils";
import {
  getLocationKitsWhereInput,
  getLocationsWhereInput,
} from "./utils.server";
import { recordEvent, recordEvents } from "../activity-event/service.server";
import { getAssetListWhereForSelectAll } from "../asset/list-where.server";
import type { CreateAssetFromContentImportPayload } from "../asset/types";
import { getPrimaryLocation } from "../asset/utils";
import {
  applyArchivedFilter,
  getLocationUpdateNoteContent,
  getKitLocationUpdateNoteContent,
} from "../asset/utils.server";
import type { ArchivedFilter } from "../asset/utils.server";
import { getKitsWhereInput } from "../kit/utils.server";
import {
  createAssetLocationMoveNotes,
  createSystemLocationNote as createSystemLocationActivityNote,
} from "../location-note/service.server";
import type { AssetLocationMove } from "../location-note/service.server";
import { createNote } from "../note/service.server";
import { getUserByID } from "../user/service.server";

const label: ErrorLabel = "Location";

const locationDb =
  db.location as unknown as Prisma.TransactionClient["location"];
const MAX_LOCATION_DEPTH = 12;

async function assertAssetsInOrganization({
  ids,
  organizationId,
  additionalData,
}: {
  ids: Asset["id"][];
  organizationId: Organization["id"];
  additionalData?: Record<string, unknown>;
}): Promise<void> {
  if (ids.length === 0) return;

  const authorizedCount = await db.asset.count({
    where: { id: { in: ids }, organizationId },
  });

  if (authorizedCount !== ids.length) {
    throw new ShelfError({
      cause: null,
      title: "无权访问",
      message:
        "You are not authorized to modify one or more of the selected assets.",
      additionalData: { ...additionalData, organizationId, ids },
      label,
      status: 403,
      shouldBeCaptured: false,
    });
  }
}

async function assertKitsInOrganization({
  ids,
  organizationId,
  additionalData,
}: {
  ids: Kit["id"][];
  organizationId: Organization["id"];
  additionalData?: Record<string, unknown>;
}): Promise<void> {
  if (ids.length === 0) return;

  const authorizedCount = await db.kit.count({
    where: { id: { in: ids }, organizationId },
  });

  if (authorizedCount !== ids.length) {
    throw new ShelfError({
      cause: null,
      title: "无权访问",
      message:
        "You are not authorized to modify one or more of the selected kits.",
      additionalData: { ...additionalData, organizationId, ids },
      label,
      status: 403,
      shouldBeCaptured: false,
    });
  }
}

export async function getLocation(
  params: Pick<Location, "id"> & {
    organizationId: Organization["id"];
    page?: number;
    perPage?: number;
    search?: string | null;
    orderBy?: string;
    orderDirection?: "asc" | "desc";
    userOrganizations?: Pick<UserOrganization, "organizationId">[];
    request?: Request;
    include?: Prisma.LocationInclude;
    withAssetsPage?: boolean;
    teamMemberIds?: string[] | null;
    archivedFilter?: ArchivedFilter;
  }
) {
  const {
    organizationId,
    id,
    page = 1,
    perPage = 8,
    search,
    userOrganizations,
    request,
    orderBy = "createdAt",
    orderDirection,
    include,
    withAssetsPage = true,
    teamMemberIds,
    archivedFilter = "all",
  } = params;

  try {
    const otherOrganizationIds = userOrganizations?.map(
      (org) => org.organizationId
    );

    const skip = page > 1 ? (page - 1) * perPage : 0;
    const take = perPage >= 1 ? perPage : 8;
    const assetsWhere: Prisma.AssetWhereInput = applyArchivedFilter(
      {},
      archivedFilter
    );

    if (search) {
      assetsWhere.title = {
        contains: search,
        mode: "insensitive",
      };
    }

    const custodyFromHere = custodyFromLocationWhere({
      locationId: id,
      multiSourcePoolIds: await getMultiSourcePoolIdsAtLocation({
        locationId: id,
        organizationIds: [organizationId, ...(otherOrganizationIds ?? [])],
      }),
    });

    if (teamMemberIds && teamMemberIds.length) {
      assetsWhere.OR = [
        ...(assetsWhere.OR ?? []),
        {
          custody: {
            some: {
              teamMemberId: { in: teamMemberIds },
              ...custodyFromHere,
            },
          },
        },
        {
          custody: {
            some: {
              custodian: { userId: { in: teamMemberIds } },
              ...custodyFromHere,
            },
          },
        },
        {
          bookingAssets: {
            some: {
              booking: {
                custodianTeamMemberId: { in: teamMemberIds },
                status: {
                  in: [BookingStatus.ONGOING, BookingStatus.OVERDUE],
                },
              },
            },
          },
        },
        {
          bookingAssets: {
            some: {
              booking: {
                custodianUserId: { in: teamMemberIds },
                status: {
                  in: [BookingStatus.ONGOING, BookingStatus.OVERDUE],
                },
              },
            },
          },
        },
        ...(teamMemberIds.includes("without-custody")
          ? [{ custody: { none: custodyFromHere } }]
          : []),
      ];
    }

    const parentInclude = {
      select: {
        id: true,
        name: true,
        parentId: true,
        _count: { select: { children: true } },
      },
    } satisfies Prisma.LocationInclude["parent"];

    const locationInclude: Prisma.LocationInclude = include
      ? { ...include, parent: parentInclude }
      : { parent: parentInclude };

    const assetsWhereForLocation: Prisma.AssetWhereInput = {
      assetLocations: { some: { locationId: id } },
      ...assetsWhere,
    };

    const [location, totalAssetsWithinLocation, assets] = await Promise.all([
      locationDb.findFirstOrThrow({
        where: {
          OR: [
            { id, organizationId },
            ...(userOrganizations?.length
              ? [{ id, organizationId: { in: otherOrganizationIds } }]
              : []),
          ],
        },
        include: locationInclude,
      }),

      include
        ? Promise.resolve(0)
        : db.asset.count({
            where: assetsWhereForLocation,
          }),

      include || !withAssetsPage
        ? Promise.resolve([] as Awaited<ReturnType<typeof db.asset.findMany>>)
        : db.asset.findMany({
            skip,
            take,
            where: assetsWhereForLocation,
            orderBy: { [orderBy]: orderDirection },
            include: {
              ...ASSET_MODEL_IMAGE_SELECT,
              category: {
                select: {
                  id: true,
                  name: true,
                  color: true,
                },
              },
              tags: {
                select: {
                  id: true,
                  name: true,
                },
              },
              assetLocations: {
                where: { locationId: id },
                select: {
                  locationId: true,
                  quantity: true,
                  assetKitId: true,
                  assetKit: {
                    select: {
                      id: true,
                      kit: { select: { id: true, name: true } },
                    },
                  },
                },
              },
              qrCodes: { take: 1, select: { id: true } },
              barcodes: { select: { id: true, type: true, value: true } },
              custody: {
                where: custodyFromHere,
                orderBy: [{ createdAt: "asc" }, { id: "asc" }],
                select: {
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
                          profilePicture: true,
                          email: true,
                        },
                      },
                    },
                  },
                },
              },
            },
          }),
    ]);

    if (
      userOrganizations?.length &&
      location.organizationId !== organizationId &&
      otherOrganizationIds?.includes(location.organizationId)
    ) {
      const redirectTo =
        typeof request !== "undefined"
          ? getRedirectUrlFromRequest(request)
          : undefined;

      throw new ShelfError({
        cause: null,
        title: "Location not found.",
        message: "",
        additionalData: {
          model: "location",
          organization: userOrganizations.find(
            (org) => org.organizationId === location.organizationId
          ),
          redirectTo,
        },
        label,
        status: 404,
        shouldBeCaptured: false,
      });
    }

    return { location, totalAssetsWithinLocation, assets };
  } catch (cause) {
    const isShelfError = isLikeShelfError(cause);

    throw new ShelfError({
      cause,
      title: "Location not found",
      message:
        "The location you are trying to access does not exist or you do not have permission to access it.",
      additionalData: {
        id,
        organizationId,
        ...(isLikeShelfError(cause) ? cause.additionalData : {}),
      },
      label,
      shouldBeCaptured: isShelfError
        ? cause.shouldBeCaptured
        : !isNotFoundError(cause),
    });
  }
}

export type LocationHierarchyEntry = Pick<
  Location,
  "id" | "name" | "parentId"
> & {
  depth: number;
};

export async function getLocationHierarchy(params: {
  organizationId: Organization["id"];
  locationId: Location["id"];
}) {
  const { organizationId, locationId } = params;

  return db.$queryRaw<LocationHierarchyEntry[]>`
    WITH RECURSIVE location_hierarchy AS (
      SELECT
        id,
        name,
        "parentId",
        "organizationId",
        0 AS depth
      FROM "Location"
      WHERE id = ${locationId} AND "organizationId" = ${organizationId}
      UNION ALL
      SELECT
        l.id,
        l.name,
        l."parentId",
        l."organizationId",
        lh.depth + 1 AS depth
      FROM "Location" l
      INNER JOIN location_hierarchy lh ON lh."parentId" = l.id
      WHERE l."organizationId" = ${organizationId}
    )
    SELECT id, name, "parentId", depth
    FROM location_hierarchy
    ORDER BY depth DESC
  `;
}

export type LocationTreeNode = Pick<Location, "id" | "name"> & {
  children: LocationTreeNode[];
};

type LocationDescendantRow = Pick<Location, "id" | "name" | "parentId">;
type SubtreeDepthRow = { maxDepth: number | null };

export async function getLocationDescendantsTree(params: {
  organizationId: Organization["id"];
  locationId: Location["id"];
}): Promise<LocationTreeNode[]> {
  const { organizationId, locationId } = params;

  const descendants = await db.$queryRaw<LocationDescendantRow[]>`
    WITH RECURSIVE location_descendants AS (
      SELECT
        id,
        name,
        "parentId",
        "organizationId"
      FROM "Location"
      WHERE "parentId" = ${locationId} AND "organizationId" = ${organizationId}
      UNION ALL
      SELECT
        l.id,
        l.name,
        l."parentId",
        l."organizationId"
      FROM "Location" l
      INNER JOIN location_descendants ld ON ld.id = l."parentId"
      WHERE l."organizationId" = ${organizationId}
    )
    SELECT id, name, "parentId"
    FROM location_descendants
  `;

  const nodes = new Map<string, LocationTreeNode>();
  const rootNodes: LocationTreeNode[] = [];

  for (const row of descendants) {
    nodes.set(row.id, { id: row.id, name: row.name, children: [] });
  }

  for (const row of descendants) {
    const node = nodes.get(row.id);
    if (!node) continue;

    if (row.parentId === locationId) {
      rootNodes.push(node);
    }

    const parentNode = row.parentId ? nodes.get(row.parentId) : null;
    if (parentNode) {
      parentNode.children.push(node);
    }
  }

  return rootNodes;
}

export async function getLocationSubtreeDepth(params: {
  organizationId: Organization["id"];
  locationId: Location["id"];
}): Promise<number> {
  const { organizationId, locationId } = params;

  const [result] = await db.$queryRaw<SubtreeDepthRow[]>`
    WITH RECURSIVE location_subtree AS (
      SELECT
        id,
        "parentId",
        "organizationId",
        0 AS depth
      FROM "Location"
      WHERE id = ${locationId} AND "organizationId" = ${organizationId}
      UNION ALL
      SELECT
        l.id,
        l."parentId",
        l."organizationId",
        ls.depth + 1 AS depth
      FROM "Location" l
      INNER JOIN location_subtree ls ON l."parentId" = ls.id
      WHERE l."organizationId" = ${organizationId}
    )
    SELECT MAX(depth) AS "maxDepth"
    FROM location_subtree
  `;

  return result?.maxDepth ?? 0;
}

export const LOCATION_LIST_INCLUDE = {
  _count: {
    select: {
      kits: true,
      assetLocations: { where: { asset: { archivedAt: null } } },
      children: true,
    },
  },
  parent: {
    select: {
      id: true,
      name: true,
      parentId: true,
      _count: { select: { children: true } },
    },
  },
  image: { select: { updatedAt: true } },
} satisfies Prisma.LocationInclude;

export async function getLocations(params: {
  organizationId: Organization["id"];
  page?: number;
  perPage?: number;
  search?: string | null;
  orderBy?: string;
  orderDirection?: "asc" | "desc";
}) {
  const {
    organizationId,
    page = 1,
    perPage = 8,
    search,
    orderBy = "createdAt",
    orderDirection = "desc",
  } = params;

  try {
    const skip = page > 1 ? (page - 1) * perPage : 0;
    const take = perPage >= 1 ? perPage : 8;
    const where = getLocationsWhereInput({ organizationId, search });

    const safeOrderBy = Object.prototype.hasOwnProperty.call(
      LOCATION_SORTING_OPTIONS,
      orderBy
    )
      ? orderBy
      : "createdAt";

    const safeOrderDirection: Prisma.SortOrder =
      orderDirection === "asc" ? "asc" : "desc";

    const orderByClause: Prisma.LocationOrderByWithRelationInput =
      safeOrderBy === "assets"
        ? { assetLocations: { _count: safeOrderDirection } }
        : { [safeOrderBy]: safeOrderDirection };

    const [locations, totalLocations] = await Promise.all([
      locationDb.findMany({
        skip,
        take,
        where,
        orderBy: [orderByClause, { id: "asc" }],
        include: LOCATION_LIST_INCLUDE,
      }),

      locationDb.count({ where }),
    ]);

    return { locations, totalLocations };
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: "Something went wrong while fetching the locations",
      additionalData: { ...params },
      label,
    });
  }
}

export async function getLocationTotalValuation({
  locationId,
  organizationId,
}: {
  locationId: Location["id"];
  organizationId: Location["organizationId"];
}) {
  const rows = await db.$queryRaw<{ total: number | null }[]>(
    Prisma.sql`
      SELECT COALESCE(SUM(
        COALESCE(a.value, 0) * LEAST(COALESCE(a.quantity, 1), placed.units)
      ), 0) AS total
      FROM (
        SELECT al."assetId", SUM(al."quantity") AS units
        FROM "AssetLocation" al
        WHERE al."locationId" = ${locationId}
        AND al."organizationId" = ${organizationId}
        GROUP BY al."assetId"
      ) placed
      JOIN "Asset" a ON a.id = placed."assetId"
      WHERE a."archivedAt" IS NULL
    `
  );

  return Number(rows[0]?.total ?? 0);
}

async function validateParentLocation({
  organizationId,
  parentId,
  currentLocationId,
}: {
  organizationId: Organization["id"];
  parentId?: Location["parentId"];
  currentLocationId?: Location["id"];
}) {
  if (!parentId) {
    return null;
  }

  if (currentLocationId && parentId === currentLocationId) {
    throw new ShelfError({
      cause: null,
      message: "A location cannot be its own parent.",
      additionalData: { currentLocationId, parentId, organizationId },
      label,
      status: 400,
      shouldBeCaptured: false,
    });
  }

  const parentLocation = await locationDb.findFirst({
    where: { id: parentId, organizationId },
    select: { id: true },
  });

  if (!parentLocation) {
    throw new ShelfError({
      cause: null,
      message: "Parent location not found.",
      additionalData: { parentId, organizationId },
      label,
      status: 404,
      shouldBeCaptured: false,
    });
  }

  const hierarchy = await getLocationHierarchy({
    organizationId,
    locationId: parentId,
  });

  const parentDepth = hierarchy.reduce(
    (maxDepth, location) => Math.max(maxDepth, location.depth),
    0
  );

  const subtreeDepth =
    currentLocationId === undefined
      ? 0
      : await getLocationSubtreeDepth({
          organizationId,
          locationId: currentLocationId,
        });

  if (parentDepth + 1 + subtreeDepth > MAX_LOCATION_DEPTH) {
    throw new ShelfError({
      cause: null,
      title: "Not allowed",
      message: `Locations cannot be nested deeper than ${MAX_LOCATION_DEPTH} levels.`,
      additionalData: {
        parentId,
        organizationId,
        parentDepth,
        subtreeDepth,
      },
      label,
      status: 400,
      shouldBeCaptured: false,
    });
  }

  if (currentLocationId && hierarchy.some((l) => l.id === currentLocationId)) {
    throw new ShelfError({
      cause: null,
      message: "A location cannot be assigned to one of its descendants.",
      additionalData: { parentId, currentLocationId, organizationId },
      label,
      status: 400,
      shouldBeCaptured: false,
    });
  }

  return parentLocation.id;
}

export async function createLocation({
  name,
  description,
  address,
  userId,
  organizationId,
  parentId,
}: Pick<Location, "description" | "name" | "address"> & {
  userId: User["id"];
  organizationId: Organization["id"];
  parentId?: Location["parentId"];
}) {
  try {
    let coordinates: { lat: number; lon: number } | null = null;
    if (address) {
      coordinates = await geolocate(address);
    }

    const validatedParentId = await validateParentLocation({
      organizationId,
      parentId,
    });

    const created = await db.$transaction(async (tx) => {
      const location = await tx.location.create({
        data: {
          name: name.trim(),
          description,
          address,
          latitude: coordinates?.lat || null,
          longitude: coordinates?.lon || null,
          user: {
            connect: {
              id: userId,
            },
          },
          organization: {
            connect: {
              id: organizationId,
            },
          },
          ...(validatedParentId && {
            parent: {
              connect: {
                id: validatedParentId,
              },
            },
          }),
        },
      });

      await recordEvent(
        {
          organizationId,
          actorUserId: userId,
          action: "LOCATION_CREATED",
          entityType: "LOCATION",
          entityId: location.id,
          locationId: location.id,
        },
        tx
      );

      return location;
    });

    return created;
  } catch (cause) {
    if (isLikeShelfError(cause)) {
      throw cause;
    }
    throw maybeUniqueConstraintViolation(cause, "Location", {
      additionalData: { userId, organizationId },
    });
  }
}

type LocationImageFiles = Pick<Location, "id" | "imageUrl" | "thumbnailUrl">;

async function safeRemoveImageFilesOfLocations(
  locations: LocationImageFiles[]
): Promise<void> {
  const LOCATIONS_PER_STORAGE_REMOVE = MAX_PUBLIC_FILES_PER_REMOVE / 2;
  const locationsWithFiles = locations.filter(
    (location) => !!location.imageUrl || !!location.thumbnailUrl
  );

  for (
    let i = 0;
    i < locationsWithFiles.length;
    i += LOCATIONS_PER_STORAGE_REMOVE
  ) {
    const chunk = locationsWithFiles.slice(i, i + LOCATIONS_PER_STORAGE_REMOVE);
    const publicUrls = chunk.flatMap((location) =>
      [location.imageUrl, location.thumbnailUrl].filter(
        (url): url is string => !!url
      )
    );
    const locationIds = chunk.map((location) => location.id);

    try {
      const { invalidUrlCount } = await removePublicFiles({ publicUrls });

      if (invalidUrlCount > 0) {
        Logger.error(
          new ShelfError({
            cause: null,
            message:
              "Skipped location image files outside the public bucket during delete",
            additionalData: { locationIds, invalidUrlCount },
            label,
          })
        );
      }
    } catch (cause) {
      Logger.error(
        new ShelfError({
          cause,
          message:
            "Failed to remove location images from storage during delete",
          additionalData: { locationIds },
          label,
        })
      );
    }
  }
}

export async function assertLocationDeleteConfirmed({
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
      locationDb
        .findFirst({ where: { id, organizationId }, select: { name: true } })
        .then((location) => location?.name ?? null),
    label,
  });
}

export async function deleteLocation({
  id,
  organizationId,
}: Pick<Location, "id" | "organizationId">) {
  try {
    const location = await db.$transaction(async (tx) => {
      const deleted = await tx.location.delete({
        where: { id, organizationId },
      });

      if (deleted.imageId) {
        await tx.image.delete({
          where: { id: deleted.imageId },
        });
      }

      return deleted;
    });

    await safeRemoveImageFilesOfLocations([location]);

    return location;
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: "Something went wrong while deleting the location",
      additionalData: { id },
      label,
    });
  }
}

export async function updateLocation(payload: {
  id: Location["id"];
  name?: Location["name"];
  address?: Location["address"];
  description?: Location["description"];
  userId: User["id"];
  organizationId: Organization["id"];
  parentId?: Location["parentId"];
}) {
  const { id, name, address, description, userId, organizationId, parentId } =
    payload;

  try {
    const currentLocation = await locationDb.findUniqueOrThrow({
      where: { id, organizationId },
      select: {
        name: true,
        description: true,
        address: true,
        latitude: true,
        longitude: true,
        parentId: true,
        parent: { select: { id: true, name: true } },
      },
    });

    let coordinates: { lat: number; lon: number } | null = null;
    let shouldUpdateCoordinates = false;

    if (address !== undefined) {
      if (address !== currentLocation.address) {
        shouldUpdateCoordinates = true;
        if (address) {
          coordinates = await geolocate(address);
        }
      }
    }

    const validatedParentId =
      parentId === undefined
        ? undefined
        : await validateParentLocation({
            organizationId,
            parentId,
            currentLocationId: id,
          });

    const updatedLocation = await db.$transaction(async (tx) => {
      const location = await tx.location.update({
        where: { id, organizationId },
        data: {
          name: name?.trim(),
          description,
          address,
          ...(shouldUpdateCoordinates && {
            latitude: coordinates?.lat || null,
            longitude: coordinates?.lon || null,
          }),
          ...(validatedParentId !== undefined && {
            parent: validatedParentId
              ? {
                  connect: {
                    id: validatedParentId,
                  },
                }
              : { disconnect: true },
          }),
        },
      });

      await recordEvent(
        {
          organizationId,
          actorUserId: userId,
          action: "LOCATION_UPDATED",
          entityType: "LOCATION",
          entityId: id,
          locationId: id,
        },
        tx
      );

      return location;
    });

    await createLocationEditNotes({
      locationId: id,
      userId,
      organizationId,
      previous: currentLocation,
      next: {
        name,
        description,
        address,
        parentId: validatedParentId,
      },
    });

    return updatedLocation;
  } catch (cause) {
    if (isLikeShelfError(cause)) {
      throw cause;
    }
    throw maybeUniqueConstraintViolation(cause, "Location", {
      additionalData: {
        id,
        userId,
        organizationId,
      },
    });
  }
}

async function createLocationEditNotes({
  locationId,
  userId,
  organizationId,
  previous,
  next,
}: {
  locationId: string;
  userId: string;
  organizationId: string;
  previous: {
    name: string;
    description: string | null;
    address: string | null;
    parentId: string | null;
    parent: { id: string; name: string } | null;
  };
  next: {
    name?: string;
    description?: string | null;
    address?: string | null;
    parentId?: string | null;
  };
}) {
  const changes: string[] = [];

  if (next.name !== undefined && next.name !== previous.name) {
    changes.push(
      `- **Name:** ${wrapNameForNote(previous.name)} → ${wrapNameForNote(
        next.name
      )}`
    );
  }

  if (next.description !== undefined) {
    const prev = previous.description?.trim() || null;
    const curr = next.description?.trim() || null;
    if (prev !== curr) {
      const tag = wrapDescriptionForNote(prev, curr);
      changes.push(`- **Description:** ${tag}`);
    }
  }

  if (next.address !== undefined) {
    const prev = previous.address?.trim() || null;
    const curr = next.address?.trim() || null;
    if (prev !== curr) {
      const prevDisplay = prev ? wrapNameForNote(prev) : "*none*";
      const currDisplay = curr ? wrapNameForNote(curr) : "*none*";
      changes.push(`- **Address:** ${prevDisplay} → ${currDisplay}`);
    }
  }

  if (next.parentId !== undefined && next.parentId !== previous.parentId) {
    const prevParent = previous.parent
      ? wrapLinkForNote(
          `/locations/${previous.parent.id}`,
          stripMarkdocDelimiters(previous.parent.name)
        )
      : "*none*";

    let newParentDisplay = "*none*";
    if (next.parentId) {
      const newParent = await locationDb.findFirst({
        where: { id: next.parentId, organizationId },
        select: { id: true, name: true },
      });
      newParentDisplay = newParent
        ? wrapLinkForNote(
            `/locations/${newParent.id}`,
            stripMarkdocDelimiters(newParent.name)
          )
        : "*unknown*";
    }

    changes.push(`- **Parent:** ${prevParent} → ${newParentDisplay}`);
  }

  if (changes.length === 0) return;

  const user = await db.user.findFirst({
    where: { id: userId },
    select: { firstName: true, lastName: true, displayName: true },
  });
  const userLink = wrapUserLinkForNote({
    ...(user ?? { displayName: null }),
    id: userId,
  });

  const content = `${userLink} updated the location:\n\n${changes.join("\n")}`;

  await createSystemLocationActivityNote({
    locationId,
    content,
    userId,
  });
}

export async function createLocationsIfNotExists({
  data,
  userId,
  organizationId,
}: {
  data: CreateAssetFromContentImportPayload[];
  userId: User["id"];
  organizationId: Organization["id"];
}): Promise<Record<string, Location["id"]>> {
  try {
    const locations = new Map(
      data
        .filter((asset) => asset.location)
        .map((asset) => [asset.location, ""])
    );

    for (const [location, _] of locations) {
      const trimmedLocation = (location as string).trim();
      const existingLocation = await locationDb.findFirst({
        where: {
          name: { equals: trimmedLocation, mode: "insensitive" },
          organizationId,
        },
      });

      if (!existingLocation) {
        const newLocation = await locationDb.create({
          data: {
            name: trimmedLocation,
            user: {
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
        locations.set(location, newLocation.id);
      } else {
        locations.set(location, existingLocation.id);
      }
    }

    return Object.fromEntries(Array.from(locations));
  } catch (cause) {
    throw new ShelfError({
      cause,
      message:
        "Something went wrong while creating locations. Seems like some of the location data in your import file is invalid. Please check and try again.",
      additionalData: { userId, organizationId },
      label,
      shouldBeCaptured: false,
    });
  }
}

export async function bulkDeleteLocations({
  locationIds,
  organizationId,
  currentSearchParams,
  confirmation,
}: {
  locationIds: Location["id"][];
  organizationId: Organization["id"];
  currentSearchParams?: string | null;
  confirmation: string | null | undefined;
}) {
  try {
    const locations = await locationDb.findMany({
      where: locationIds.includes(ALL_SELECTED_KEY)
        ? getLocationsWhereInput({ organizationId, currentSearchParams })
        : { id: { in: locationIds }, organizationId },
      select: { id: true, imageId: true, imageUrl: true, thumbnailUrl: true },
    });

    assertBulkDeleteConfirmed({
      selectedIds: locationIds,
      confirmation,
      matchedCount: locations.length,
      noun: { one: "location", many: "locations" },
      label,
    });

    await db.$transaction(async (tx) => {
      await tx.location.deleteMany({
        where: { id: { in: locations.map((location) => location.id) } },
      });

      const locationWithImages = locations.filter(
        (location) => !!location.imageId
      );
      await tx.image.deleteMany({
        where: {
          id: {
            in: locationWithImages.map((location) => {
              invariant(location.imageId, "Image not found to delete");
              return location.imageId;
            }),
          },
        },
      });
    });

    void safeRemoveImageFilesOfLocations(locations);
  } catch (cause) {
    rethrowIfClientError(cause);

    throw new ShelfError({
      cause,
      message: "Something went wrong while bulk deleting locations.",
      additionalData: { locationIds, organizationId },
      label,
    });
  }
}

export async function updateLocationImage({
  organizationId,
  request,
  locationId,
  prevImageUrl,
  prevThumbnailUrl,
}: {
  organizationId: Organization["id"];
  request: Request;
  locationId: Location["id"];
  prevImageUrl?: string | null;
  prevThumbnailUrl?: string | null;
}) {
  try {
    const fileData = await parseFileFormData({
      request,
      bucketName: PUBLIC_BUCKET,
      newFileName: getFileUploadPath({
        organizationId,
        type: "locations",
        typeId: locationId,
      }),
      resizeOptions: {
        width: 1200,
        withoutEnlargement: true,
      },
      generateThumbnail: true,
      thumbnailSize: 108,
      maxFileSize: DEFAULT_MAX_IMAGE_UPLOAD_SIZE,
    });

    const image = fileData.get("image") as string | null;
    if (!image) {
      return;
    }

    let imagePath: string;
    let thumbnailPath: string | null = null;

    try {
      const parsedImage = JSON.parse(image);
      if (parsedImage.originalPath) {
        imagePath = parsedImage.originalPath;
        thumbnailPath = parsedImage.thumbnailPath;
      } else {
        imagePath = image;
      }
    } catch (_error) {
      imagePath = image;
    }

    const {
      data: { publicUrl: imagePublicUrl },
    } = getSupabaseAdmin().storage.from(PUBLIC_BUCKET).getPublicUrl(imagePath);

    let thumbnailPublicUrl: string | undefined;
    if (thumbnailPath) {
      const {
        data: { publicUrl },
      } = getSupabaseAdmin()
        .storage.from(PUBLIC_BUCKET)
        .getPublicUrl(thumbnailPath);
      thumbnailPublicUrl = publicUrl;
    }

    await locationDb.update({
      where: { id: locationId, organizationId },
      data: {
        imageUrl: imagePublicUrl,
        thumbnailUrl: thumbnailPublicUrl ? thumbnailPublicUrl : undefined,
      },
    });

    if (prevImageUrl) {
      await removePublicFile({ publicUrl: prevImageUrl });
    }

    if (prevThumbnailUrl) {
      await removePublicFile({ publicUrl: prevThumbnailUrl });
    }
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: isLikeShelfError(cause)
        ? cause.message
        : "Something went wrong while updating the location image.",
      additionalData: { locationId, field: "image" },
      label,
    });
  }
}

export async function generateLocationWithImages({
  organizationId,
  numberOfLocations,
  image,
  userId,
}: {
  userId: User["id"];
  organizationId: Organization["id"];
  numberOfLocations: number;
  image: File;
}) {
  try {
    const blob = Buffer.from(await image.arrayBuffer());
    const contentType = assertUploadedImageContentType(blob, {
      userId,
      organizationId,
      field: "image",
    });

    for (let i = 1; i <= numberOfLocations; i++) {
      const imageCreated = await db.image.create({
        data: {
          blob,
          contentType,
          ownerOrg: { connect: { id: organizationId } },
          user: { connect: { id: userId } },
        },
      });

      await locationDb.create({
        data: {
          name: id(),
          image: { connect: { id: imageCreated.id } },
          user: {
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
    }
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: isLikeShelfError(cause)
        ? cause.message
        : "Something went wrong while generating locations.",
      additionalData: { organizationId, numberOfLocations },
      label,
    });
  }
}

export async function getLocationKits(
  params: Pick<Location, "id"> & {
    organizationId: Organization["id"];
    page?: number;
    perPage?: number;
    search?: string | null;
    orderBy?: string;
    orderDirection?: "asc" | "desc";
    teamMemberIds?: string[] | null;
  }
) {
  const {
    organizationId,
    id,
    page = 1,
    perPage = 8,
    search,
    orderBy = "createdAt",
    orderDirection,
    teamMemberIds,
  } = params;

  try {
    const skip = page > 1 ? (page - 1) * perPage : 0;
    const take = perPage >= 1 ? perPage : 8;
    const kitWhere = getLocationKitsWhereInput({
      organizationId,
      locationId: id,
      search,
      teamMemberIds,
    });

    const [kits, totalKits] = await Promise.all([
      db.kit.findMany({
        where: kitWhere,
        include: {
          category: true,
          qrCodes: { take: 1, select: { id: true } },
          barcodes: { select: { id: true, type: true, value: true } },
          custody: {
            select: {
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
                      profilePicture: true,
                      email: true,
                    },
                  },
                },
              },
            },
          },
        },
        skip,
        take,
        orderBy: { [orderBy]: orderDirection },
      }),
      db.kit.count({ where: kitWhere }),
    ]);

    return { kits, totalKits };
  } catch (cause) {
    throw new ShelfError({
      cause,
      title: "Something went wrong while fetching the location kits",
      message:
        "Something went wrong while fetching the location kits. Please try again or contact support.",
      label,
    });
  }
}

export async function createLocationChangeNote({
  currentLocation,
  newLocation,
  firstName,
  lastName,
  displayName,
  assetId,
  userId,
  isRemoving,
  organizationId,
  type,
  unitOfMeasure,
  quantity,
}: {
  currentLocation: Pick<Location, "id" | "name"> | null;
  newLocation: Pick<Location, "id" | "name"> | null;
  firstName: string;
  lastName: string;
  displayName: string | null;
  assetId: Asset["id"];
  userId: User["id"];
  isRemoving: boolean;
  organizationId: string;
  type?: AssetType;
  unitOfMeasure?: string | null;
  quantity?: number | null;
}) {
  try {
    const message = getLocationUpdateNoteContent({
      currentLocation,
      newLocation,
      userId,
      firstName,
      lastName,
      displayName,
      isRemoving,
      type,
      unitOfMeasure,
      quantity,
    });

    await createNote({
      content: message,
      type: "UPDATE",
      userId,
      assetId,
      organizationId,
    });
  } catch (cause) {
    throw new ShelfError({
      cause,
      message:
        "Something went wrong while creating a location change note. Please try again or contact support",
      additionalData: { userId, assetId },
      label,
    });
  }
}

async function createBulkLocationChangeNotes({
  modifiedAssets,
  assetIds,
  removedAssetIds,
  userId,
  location,
  organizationId,
  assetQuantities = {},
}: {
  modifiedAssets: Prisma.AssetGetPayload<{
    select: {
      title: true;
      id: true;
      type: true;
      quantity: true;
      unitOfMeasure: true;
      assetLocations: {
        select: {
          locationId: true;
          quantity: true;
          assetKitId: true;
          location: {
            select: {
              name: true;
              id: true;
            };
          };
        };
      };
      user: {
        select: {
          firstName: true;
          lastName: true;
          displayName: true;
          id: true;
        };
      };
    };
  }>[];
  assetIds: Asset["id"][];
  removedAssetIds: Asset["id"][];
  userId: User["id"];
  location: Pick<Location, "id" | "name">;
  organizationId: string;
  assetQuantities?: Record<string, number>;
}) {
  try {
    const user = await db.user
      .findFirstOrThrow({
        where: {
          id: userId,
        },
        select: {
          firstName: true,
          lastName: true,
          displayName: true,
        },
      })
      .catch((cause) => {
        throw new ShelfError({
          cause,
          message: "User not found",
          additionalData: { userId },
          label,
        });
      });

    const moves: AssetLocationMove[] = [];

    for (const asset of modifiedAssets) {
      const isRemoving = removedAssetIds.includes(asset.id);
      const isNew = assetIds.includes(asset.id);
      const newLocation = isRemoving ? null : location;
      const isQtyTracked = asset.type === AssetType.QUANTITY_TRACKED;
      const assetPrimaryLocation = getPrimaryLocation(asset);

      let currentLocation: { id: string; name: string } | null = null;
      if (isRemoving) {
        currentLocation = { id: location.id, name: location.name };
      } else if (!isQtyTracked && assetPrimaryLocation) {
        currentLocation = {
          id: assetPrimaryLocation.id,
          name: assetPrimaryLocation.name,
        };
      }

      if (isNew || isRemoving) {
        const affectedQuantity = isRemoving
          ? asset.assetLocations.find(
              (al) => al.locationId === location.id && al.assetKitId == null
            )?.quantity ?? null
          : assetQuantities[asset.id] ?? asset.quantity ?? null;

        await createLocationChangeNote({
          currentLocation,
          newLocation,
          firstName: user.firstName || "",
          lastName: user.lastName || "",
          displayName: user.displayName,
          assetId: asset.id,
          userId,
          isRemoving,
          organizationId,
          type: asset.type,
          unitOfMeasure: asset.unitOfMeasure,
          quantity: affectedQuantity,
        });

        moves.push({
          asset,
          from: currentLocation,
          to: newLocation,
          quantity: affectedQuantity,
        });
      }
    }

    await createAssetLocationMoveNotes({
      moves,
      actor: { ...user, id: userId },
    });
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: "Something went wrong while creating bulk location change notes",
      additionalData: { userId, assetIds, removedAssetIds },
      label,
    });
  }
}

export async function updateLocationAssets({
  assetIds,
  organizationId,
  locationId,
  userId,
  request,
  removedAssetIds,
  assetQuantities = {},
}: {
  assetIds: Asset["id"][];
  organizationId: Location["organizationId"];
  locationId: Location["id"];
  userId: User["id"];
  request: Request;
  removedAssetIds: Asset["id"][];
  assetQuantities?: Record<string, number>;
}) {
  try {
    const location = await locationDb
      .findUniqueOrThrow({
        where: {
          id: locationId,
          organizationId,
        },
        include: {
          assetLocations: {
            select: { assetId: true, quantity: true },
          },
        },
      })
      .catch((cause) => {
        if (isNotFoundError(cause)) {
          throw new ShelfError({
            cause,
            message: "Location not found",
            additionalData: { locationId, userId, organizationId },
            status: 404,
            label: "Location",
            shouldBeCaptured: false,
          });
        }
        throw cause;
      });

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

      const locationAssets = location.assetLocations.map((al) => al.assetId);
      assetIds = [
        ...new Set([
          ...allAssets.map((asset) => asset.id),
          ...locationAssets.filter((asset) => !removedAssetIds.includes(asset)),
        ]),
      ];
    }

    await assertAssetsInOrganization({
      ids: Array.from(new Set([...assetIds, ...removedAssetIds])),
      organizationId,
      additionalData: { userId, locationId },
    });

    const existingAssetIdQtyMap = new Map(
      location.assetLocations.map((al) => [al.assetId, al.quantity])
    );
    const existingAssetIds = new Set(existingAssetIdQtyMap.keys());
    const actuallyNewAssetIds = assetIds.filter(
      (id) => !existingAssetIds.has(id)
    );

    await assertAssetsAreNotArchived({
      assetIds: actuallyNewAssetIds,
      organizationId,
      actorUserId: userId,
    });

    const alreadyAtLocationIds = assetIds.filter((id) =>
      existingAssetIds.has(id)
    );
    const qtyEditedAssetIds = alreadyAtLocationIds.filter((id) => {
      const submitted = assetQuantities[id];
      if (submitted == null) return false;
      return existingAssetIdQtyMap.get(id) !== submitted;
    });

    const modifiedAssets = await db.asset
      .findMany({
        where: {
          id: {
            in: [
              ...actuallyNewAssetIds,
              ...removedAssetIds,
              ...qtyEditedAssetIds,
            ],
          },
          organizationId,
        },
        select: {
          title: true,
          id: true,
          type: true,
          quantity: true,
          unitOfMeasure: true,
          assetLocations: {
            select: {
              locationId: true,
              quantity: true,
              assetKitId: true,
              location: {
                select: {
                  name: true,
                  id: true,
                },
              },
            },
          },
          user: {
            select: {
              firstName: true,
              lastName: true,
              displayName: true,
              id: true,
            },
          },
        },
      })
      .catch((cause) => {
        throw new ShelfError({
          cause,
          message:
            "Something went wrong while fetching the assets. Please try again or contact support.",
          additionalData: { assetIds, removedAssetIds, userId, locationId },
          label: "Assets",
        });
      });

    const oversubscribed: Array<{
      assetId: string;
      title: string;
      submitted: number;
      max: number;
      breakdown: {
        total: number;
        otherLocations: number;
        kitDrivenAtThisLocation: number;
      };
    }> = [];
    const validateIds = new Set([...actuallyNewAssetIds, ...qtyEditedAssetIds]);
    for (const asset of modifiedAssets) {
      if (!validateIds.has(asset.id)) continue;
      if (asset.type !== AssetType.QUANTITY_TRACKED) continue;
      const submitted = assetQuantities[asset.id];
      if (submitted == null) continue;

      const totalQty = asset.quantity ?? 0;
      const otherLocationsQty = asset.assetLocations
        .filter((al) => al.locationId !== locationId)
        .reduce((sum, al) => sum + (al.quantity ?? 0), 0);
      const kitDrivenAtThisLocation = asset.assetLocations
        .filter((al) => al.locationId === locationId && al.assetKitId != null)
        .reduce((sum, al) => sum + (al.quantity ?? 0), 0);
      const manualAtThisLocation =
        asset.assetLocations.find(
          (al) => al.locationId === locationId && al.assetKitId == null
        )?.quantity ?? 0;
      const spaceWithoutMe = Math.max(
        0,
        totalQty - otherLocationsQty - kitDrivenAtThisLocation
      );
      const max = Math.max(manualAtThisLocation, spaceWithoutMe);

      if (submitted > max) {
        oversubscribed.push({
          assetId: asset.id,
          title: asset.title,
          submitted,
          max,
          breakdown: {
            total: totalQty,
            otherLocations: otherLocationsQty,
            kitDrivenAtThisLocation,
          },
        });
      }
    }
    if (oversubscribed.length > 0) {
      const detail = oversubscribed
        .map((o) => {
          const parts: string[] = [];
          parts.push(`requested ${o.submitted}, max ${o.max}`);
          if (o.breakdown.kitDrivenAtThisLocation > 0) {
            parts.push(
              `${o.breakdown.kitDrivenAtThisLocation} via kits at this location`
            );
          }
          if (o.breakdown.otherLocations > 0) {
            parts.push(`${o.breakdown.otherLocations} placed elsewhere`);
          }
          parts.push(`total ${o.breakdown.total}`);
          return `${o.title} (${parts.join("; ")})`;
        })
        .join(". ");
      throw new ShelfError({
        cause: null,
        title: "Quantity exceeds available pool",
        message: `Submitted quantity exceeds the strict-available pool for: ${detail}.`,
        additionalData: {
          locationId,
          userId,
          organizationId,
          oversubscribed,
        },
        status: 400,
        label: "Location",
        shouldBeCaptured: false,
      });
    }

    const movedIndividualPriorLocations = new Map<
      string,
      { id: string; name: string }
    >();
    for (const asset of modifiedAssets) {
      if (!actuallyNewAssetIds.includes(asset.id)) continue;
      if (asset.type !== AssetType.INDIVIDUAL) continue;
      const priorRow = asset.assetLocations[0];
      if (!priorRow) continue;
      movedIndividualPriorLocations.set(asset.id, {
        id: priorRow.location.id,
        name: priorRow.location.name,
      });
    }
    const crossLocationMovedIds = Array.from(
      movedIndividualPriorLocations.keys()
    );

    const rehomes: Array<{
      assetId: string;
      result: CustodyRehomeResult;
    }> = [];

    await db.$transaction(async (tx) => {
      const poolIds = modifiedAssets
        .filter((asset) => asset.type === AssetType.QUANTITY_TRACKED)
        .map((asset) => asset.id);
      const lockedPools = await lockAssetsForQuantityUpdate(
        tx,
        poolIds,
        organizationId
      );
      const poolTotals = new Map(
        lockedPools.map((pool) => [pool.id, pool.quantity ?? 0])
      );
      const custodyBefore = await loadCustodySourcesForAssets(
        tx,
        lockedPools.map((pool) => ({ id: pool.id, total: pool.quantity ?? 0 }))
      );
      const stockBefore = await readStockStates(tx, {
        assetIds: lockedPools.map((pool) => pool.id),
        organizationId,
      });

      if (crossLocationMovedIds.length > 0) {
        await tx.assetLocation.deleteMany({
          where: {
            assetId: { in: crossLocationMovedIds },
            assetKitId: null,
          },
        });
      }

      if (assetIds.length > 0) {
        if (actuallyNewAssetIds.length > 0) {
          const newPivotRows = modifiedAssets
            .filter((a) => actuallyNewAssetIds.includes(a.id))
            .map((asset) => ({
              assetId: asset.id,
              locationId,
              organizationId,
              quantity:
                asset.type === AssetType.QUANTITY_TRACKED
                  ? assetQuantities[asset.id] ?? asset.quantity ?? 1
                  : 1,
            }));
          if (newPivotRows.length > 0) {
            await tx.assetLocation.createMany({
              data: newPivotRows,
              skipDuplicates: true,
            });
          }
        }
      }

      if (qtyEditedAssetIds.length > 0) {
        for (const assetId of qtyEditedAssetIds) {
          const submitted = assetQuantities[assetId];
          if (submitted == null) continue;
          await tx.assetLocation.updateMany({
            where: { assetId, locationId, assetKitId: null },
            data: { quantity: submitted },
          });
        }
      }

      if (removedAssetIds.length > 0) {
        await tx.assetLocation.deleteMany({
          where: {
            assetKitId: null,
            assetId: { in: removedAssetIds },
            locationId,
            organizationId,
          },
        });
      }

      const assetById = new Map(modifiedAssets.map((a) => [a.id, a]));

      const locEvents: Parameters<typeof recordEvents>[0] = [
        ...actuallyNewAssetIds.map((assetId) => {
          const movedFrom = movedIndividualPriorLocations.get(assetId);
          const asset = assetById.get(assetId);
          const placedQty =
            assetQuantities[assetId] ?? asset?.quantity ?? undefined;
          return {
            organizationId,
            actorUserId: userId,
            action: "ASSET_LOCATION_CHANGED" as const,
            entityType: "ASSET" as const,
            entityId: assetId,
            assetId,
            locationId,
            field: "locationId",
            fromValue: movedFrom?.id ?? null,
            toValue: locationId,
            ...(asset ? { meta: assetQtyMeta(asset, placedQty) } : {}),
          };
        }),
        ...removedAssetIds.map((assetId) => {
          const asset = assetById.get(assetId);
          const removedQty = asset?.assetLocations.find(
            (al) => al.locationId === locationId && al.assetKitId == null
          )?.quantity;
          return {
            organizationId,
            actorUserId: userId,
            action: "ASSET_LOCATION_CHANGED" as const,
            entityType: "ASSET" as const,
            entityId: assetId,
            assetId,
            field: "locationId",
            fromValue: locationId,
            toValue: null,
            ...(asset ? { meta: assetQtyMeta(asset, removedQty) } : {}),
          };
        }),
      ];
      if (locEvents.length > 0) {
        await recordEvents(locEvents, tx);
      }

      rehomes.push(
        ...(await rehomeCustodyForPlacementChanges(tx, {
          before: custodyBefore,
          totals: poolTotals,
          destinationFor: (assetId) =>
            removedAssetIds.includes(assetId) ? null : locationId,
        }))
      );

      await recordStockChanges(tx, {
        organizationId,
        userId,
        changes: lockedPools.map((pool) => ({
          assetId: pool.id,
          before: stockBefore.get(pool.id),
        })),
      });
    });

    for (const { assetId, result } of rehomes) {
      const asset = modifiedAssets.find((a) => a.id === assetId);
      if (!asset) continue;
      await createCustodyRehomeNote({
        result,
        asset: {
          id: asset.id,
          type: asset.type,
          unitOfMeasure: asset.unitOfMeasure,
        },
        userId,
        organizationId,
      });
    }

    await createBulkLocationChangeNotes({
      modifiedAssets,
      assetIds: actuallyNewAssetIds,
      removedAssetIds,
      userId,
      location,
      organizationId,
      assetQuantities,
    });
  } catch (cause) {
    throwIfAssetQuantityOverAllocation(cause, {
      label,
      additionalData: { assetIds, organizationId, locationId },
    });
    throwIfIndividualAssetAlreadyPlaced(cause, {
      label,
      additionalData: { assetIds, organizationId, locationId },
    });

    if (isLikeShelfError(cause)) {
      throw cause;
    }
    throw new ShelfError({
      cause,
      message: "Something went wrong while updating the location assets.",
      additionalData: { assetIds, organizationId, locationId },
      label,
    });
  }
}

export async function updateLocationKits({
  locationId,
  kitIds,
  removedKitIds,
  organizationId,
  userId,
  request,
}: {
  locationId: Location["id"];
  kitIds: Kit["id"][];
  removedKitIds: Kit["id"][];
  organizationId: Location["organizationId"];
  userId: User["id"];
  request: Request;
}) {
  try {
    const location = await locationDb
      .findUniqueOrThrow({
        where: { id: locationId, organizationId },
        include: {
          kits: {
            select: {
              id: true,
              assetKits: { select: { asset: { select: { id: true } } } },
            },
          },
        },
      })
      .catch((cause) => {
        if (isNotFoundError(cause)) {
          throw new ShelfError({
            cause,
            message: "Location not found",
            additionalData: { locationId, userId, organizationId },
            status: 404,
            label: "Location",
            shouldBeCaptured: false,
          });
        }
        throw cause;
      });

    const hasSelectedAll = kitIds.includes(ALL_SELECTED_KEY);
    if (hasSelectedAll) {
      const searchParams = getCurrentSearchParams(request);
      const kitWhere = getKitsWhereInput({
        organizationId,
        currentSearchParams: searchParams.toString(),
        allowedTeamMemberIds: "all",
      });

      const allKits = await db.kit.findMany({
        where: kitWhere,
        select: {
          id: true,
          assetKits: { select: { asset: { select: { id: true } } } },
        },
      });

      const locationKits = location.kits.map((kit) => kit.id);
      kitIds = [
        ...new Set([
          ...allKits.map((kit) => kit.id),
          ...locationKits.filter((kit) => !removedKitIds.includes(kit)),
        ]),
      ];
    }

    await assertKitsInOrganization({
      ids: Array.from(new Set([...kitIds, ...removedKitIds])),
      organizationId,
      additionalData: { userId, locationId },
    });

    const existingKitIds = new Set(location.kits.map((k) => k.id));
    const actuallyNewKitIds = kitIds.filter((id) => !existingKitIds.has(id));

    const existingKitAssetIds = new Set(
      location.kits.flatMap((kit) => kit.assetKits.map((ak) => ak.asset.id))
    );

    if (kitIds.length > 0) {
      const kitsToAdd = await db.kit.findMany({
        where: { id: { in: kitIds }, organizationId },
        select: {
          id: true,
          name: true,
          locationId: true,
          location: { select: { id: true, name: true } },
          assetKits: {
            where: { asset: { archivedAt: null } },
            select: {
              asset: {
                select: {
                  id: true,
                  title: true,
                  type: true,
                  quantity: true,
                  assetLocations: {
                    select: {
                      location: { select: { id: true, name: true } },
                    },
                  },
                },
              },
            },
          },
        },
      });

      const assetIds = kitsToAdd.flatMap((kit) =>
        kit.assetKits.map((ak) => ak.asset.id)
      );

      const flattenedKitAssets = kitsToAdd.flatMap((kit) => kit.assetKits);
      await db
        .$transaction(async (tx) => {
          await tx.location.update({
            where: {
              id: locationId,
              organizationId,
            },
            data: {
              kits: {
                connect: kitIds.map((id) => ({ id })),
              },
            },
          });

          if (flattenedKitAssets.length > 0) {
            const newKitIds = kitsToAdd.map((k) => k.id);
            await tx.assetLocation.deleteMany({
              where: {
                assetKit: {
                  kitId: { in: newKitIds },
                  asset: { archivedAt: null },
                },
              },
            });
            const assetKitsForKits = await tx.assetKit.findMany({
              where: {
                kitId: { in: newKitIds },
                asset: { archivedAt: null },
              },
              select: { id: true, assetId: true, quantity: true },
            });
            if (assetKitsForKits.length > 0) {
              await tx.assetLocation.createMany({
                data: assetKitsForKits.map((ak) => ({
                  assetId: ak.assetId,
                  locationId,
                  organizationId,
                  quantity: ak.quantity,
                  assetKitId: ak.id,
                })),
              });
            }
          }
        })
        .catch((cause) => {
          throwIfAssetQuantityOverAllocation(cause, {
            label,
            additionalData: { kitIds, userId, locationId },
          });
          throwIfIndividualAssetAlreadyPlaced(cause, {
            label,
            additionalData: { kitIds, userId, locationId },
          });
          throw new ShelfError({
            cause,
            message:
              "Something went wrong while adding the kits to the location. Please try again or contact support.",
            additionalData: { kitIds, userId, locationId },
            label,
          });
        });

      const user = await getUserByID(userId, {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          displayName: true,
        } satisfies Prisma.UserSelect,
      });

      const kitsSummary = kitsToAdd
        .filter((kit) => actuallyNewKitIds.includes(kit.id))
        .map((kit) => ({
          id: kit.id,
          name: kit.name ?? kit.id,
        }));

      if (kitsSummary.length > 0) {
        const userLink = wrapUserLinkForNote({ ...user, id: userId });

        const actuallyNewKits = kitsToAdd.filter((kit) =>
          actuallyNewKitIds.includes(kit.id)
        );
        const prevLocLinks = [
          ...new Map(
            actuallyNewKits
              .filter((k) => k.locationId && k.locationId !== locationId)
              .map((k) => [
                k.locationId!,
                wrapLinkForNote(
                  `/locations/${k.locationId}`,
                  k.location?.name ?? "Unknown"
                ),
              ])
          ).values(),
        ];
        const movedFromSuffix =
          prevLocLinks.length > 0
            ? ` Moved from ${prevLocLinks.join(", ")}.`
            : "";

        await createSystemLocationActivityNote({
          locationId,
          content: `${userLink} added ${buildKitListMarkup(
            kitsSummary,
            "added"
          )} to ${formatLocationLink(location)}.${movedFromSuffix}`,
          userId,
        });

        const byPrevLoc = new Map<
          string,
          { name: string; kits: Array<{ id: string; name: string }> }
        >();
        for (const kit of actuallyNewKits) {
          if (!kit.locationId || kit.locationId === locationId) continue;
          const prevLocName = kit.location?.name ?? "Unknown";
          const existing = byPrevLoc.get(kit.locationId);
          if (existing) {
            existing.kits.push({ id: kit.id, name: kit.name ?? kit.id });
          } else {
            byPrevLoc.set(kit.locationId, {
              name: prevLocName,
              kits: [{ id: kit.id, name: kit.name ?? kit.id }],
            });
          }
        }
        for (const [locId, { name, kits }] of byPrevLoc) {
          const prevLocLink = wrapLinkForNote(`/locations/${locId}`, name);
          const kitMarkup = buildKitListMarkup(kits, "removed");
          const movedTo = ` Moved to ${formatLocationLink(location)}.`;
          await createSystemLocationActivityNote({
            locationId: locId,
            content: `${userLink} removed ${kitMarkup} from ${prevLocLink}.${movedTo}`,
            userId,
          });
        }
      }

      if (assetIds.length > 0) {
        const allAssets = kitsToAdd
          .flatMap((kit) => kit.assetKits.map((ak) => ak.asset))
          .filter((asset) => !existingKitAssetIds.has(asset.id));

        await Promise.all(
          allAssets.map((asset) =>
            createNote({
              content: getKitLocationUpdateNoteContent({
                currentLocation: getPrimaryLocation(asset),
                newLocation: location,
                userId,
                firstName: user?.firstName ?? "",
                lastName: user?.lastName ?? "",
                isRemoving: false,
              }),
              type: "UPDATE",
              userId,
              assetId: asset.id,
              organizationId,
            })
          )
        );
      }
    }

    if (removedKitIds.length > 0) {
      const kitsBeingRemoved = await db.kit.findMany({
        where: { id: { in: removedKitIds }, organizationId },
        select: {
          id: true,
          name: true,
          assetKits: {
            where: { asset: { archivedAt: null } },
            select: { asset: { select: { id: true, title: true } } },
          },
        },
      });

      const removedAssetIds = kitsBeingRemoved.flatMap((kit) =>
        kit.assetKits.map((ak) => ak.asset.id)
      );

      await db
        .$transaction(async (tx) => {
          await tx.location.update({
            where: {
              organizationId,
              id: locationId,
            },
            data: {
              kits: {
                disconnect: removedKitIds.map((id) => ({ id })),
              },
            },
          });

          if (removedAssetIds.length > 0) {
            await tx.assetLocation.deleteMany({
              where: {
                assetKit: {
                  kitId: { in: removedKitIds },
                  asset: { archivedAt: null },
                },
                locationId,
                organizationId,
              },
            });
          }
        })
        .catch((cause) => {
          throw new ShelfError({
            cause,
            message:
              "Something went wrong while removing the kits from the location. Please try again or contact support.",
            additionalData: { removedKitIds, userId, locationId },
            label: "Location",
          });
        });

      if (removedAssetIds.length > 0) {
        const user = await getUserByID(userId, {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            displayName: true,
          } satisfies Prisma.UserSelect,
        });
        const allRemovedAssets = kitsBeingRemoved.flatMap((kit) =>
          kit.assetKits.map((ak) => ak.asset)
        );

        const removedKitsSummary = kitsBeingRemoved.map((kit) => ({
          id: kit.id,
          name: kit.name ?? kit.id,
        }));

        if (removedKitsSummary.length > 0) {
          const userLink = wrapUserLinkForNote({ ...user, id: userId });

          await createSystemLocationActivityNote({
            locationId,
            content: `${userLink} removed ${buildKitListMarkup(
              removedKitsSummary,
              "removed"
            )} from ${formatLocationLink(location)}.`,
            userId,
          });
        }

        await Promise.all(
          allRemovedAssets.map((asset) =>
            createNote({
              content: getKitLocationUpdateNoteContent({
                currentLocation: location,
                newLocation: null,
                userId,
                firstName: user?.firstName ?? "",
                lastName: user?.lastName ?? "",
                isRemoving: true,
              }),
              type: "UPDATE",
              userId,
              assetId: asset.id,
              organizationId,
            })
          )
        );
      }
    }
  } catch (cause) {
    if (isLikeShelfError(cause)) {
      throw cause;
    }
    throw new ShelfError({
      cause,
      message: "Something went wrong while updating the location kits.",
      additionalData: { locationId, kitIds },
      label,
    });
  }
}
