import type {
  Category,
  Location,
  Qr,
  Asset,
  User,
  Tag,
  Organization,
  TeamMember,
  Kit,
  AssetIndexSettings,
  UserOrganization,
  BarcodeType,
  ConsumptionType,
  Currency,
} from "@prisma/client";
import {
  AssetStatus,
  AssetType,
  BookingStatus,
  ConsumptionCategory,
  ErrorCorrection,
  KitStatus,
  Prisma,
  TagUseFor,
} from "@prisma/client";
import { withPrismaRetry } from "@shelf/database";
import {
  archivedAssetsRefusal,
  KIT_IN_USE_REINSTATE_REASON,
} from "@shelf/labels";
import { releaseCategory } from "@shelf/quantity-control";
import { LRUCache } from "lru-cache";
import type { LoaderFunctionArgs } from "react-router";
import { extractStoragePath } from "~/components/assets/asset-image/utils";
import type { Filter } from "~/components/assets/assets-index/advanced-filters/schema";
import type {
  SortingDirection,
  SortingOptions,
} from "~/components/list/filters/sort-by";
import { db } from "~/database/db.server";
import { LONG_TRANSACTION_OPTIONS } from "~/database/transaction-options.server";
import { getSupabaseAdmin } from "~/integrations/supabase/client";
import {
  assertAssetQuantityNotBelowReservations,
  computeCustodyAvailability,
} from "~/modules/asset/availability-primitives.server";
import type { ReleaseLine } from "~/modules/asset/custody-source";
import {
  UNPLACED_SOURCE,
  bookedOutFromSource,
  custodyFromSource,
  custodySourceKey,
  hasMultipleSources,
  isUnplacedSource,
  placedAtSource,
  planDrainRelease,
  resolveCustodySource,
  sourceShortfall,
  unitsLeftAtSource,
  unplacedUnits,
} from "~/modules/asset/custody-source";
import {
  createCustodyRehomeNote,
  createCustodySourceLocationNote,
  loadCustodySources,
  rehomeCustodyForPlacementChange,
} from "~/modules/asset/custody-source.server";
import type { BookableListScope } from "~/modules/asset/list-scope.server";
import {
  assertStockNotBelowManualPlacements,
  reconcileManualPlacementsForStockDecrease,
  reportAmbiguousPlacementReconcile,
} from "~/modules/asset/placement-reconcile.server";
import {
  canDuplicateAsset,
  getPrimaryLocation,
  isQuantityTracked,
} from "~/modules/asset/utils";
import { planModelDefaultFill } from "~/modules/asset-model/defaults";
import {
  applyAssetModelDefaultsToAssets,
  getAssetModelDefaults,
  getAssetModelsDefaults,
} from "~/modules/asset-model/defaults.server";
import {
  updateBarcodes,
  validateBarcodeUniqueness,
  parseBarcodesFromImportData,
  releaseUnattachedBarcodes,
  importDataHasBarcodes,
} from "~/modules/barcode/service.server";
import { normalizeBarcodeValue } from "~/modules/barcode/validation";
import { findModelReservationsShortAfterArchive } from "~/modules/booking-model-request/service.server";
import {
  createCategoriesIfNotExists,
  getCategory,
} from "~/modules/category/service.server";
import {
  assertNoKitDerivedCustody,
  assertNotKitMembers,
} from "~/modules/custody/service.server";
import { getPrimaryCustody, hasCustody } from "~/modules/custody/utils";
import {
  createCustomFieldsIfNotExists,
  getActiveCustomFields,
} from "~/modules/custom-field/service.server";
import { bulkAssignKitCustody } from "~/modules/kit/service.server";
import {
  createLocationChangeNote,
  createLocationsIfNotExists,
} from "~/modules/location/service.server";
import { createLoadUserForNotes } from "~/modules/note/load-user-for-notes.server";
import { getQr, parseQrCodesFromImportData } from "~/modules/qr/service.server";
import { createTagsIfNotExists } from "~/modules/tag/service.server";
import {
  createTeamMemberIfNotExists,
  getTeamMemberForCustodianFilter,
  scopeCustodianFilterIds,
} from "~/modules/team-member/service.server";
import type { AllowedModelNames } from "~/routes/api+/model-filters";
import { assetQtyMeta, formatUnitCount } from "~/utils/asset-quantity";
import { withBackgroundWriteSlot } from "~/utils/background-write-limiter.server";
import { getLocale } from "~/utils/client-hints";
import {
  ASSET_MAX_IMAGE_UPLOAD_SIZE,
  LEGACY_CUID_LENGTH,
} from "~/utils/constants";
import {
  getFiltersFromRequest,
  setCookie,
  updateCookieWithPerPage,
  userPrefs,
} from "~/utils/cookies.server";
import {
  buildCustomFieldValue,
  formatInvalidNumericCustomFieldMessage,
  getDefinitionFromCsvHeader,
} from "~/utils/custom-fields";
import { dateTimeInUnix } from "~/utils/date-time-in-unix";
import {
  assertBulkDeleteConfirmed,
  assertDeleteConfirmedFor,
} from "~/utils/delete-confirmation.server";
import type { AdditionalData, ErrorLabel } from "~/utils/error";
import {
  ShelfError,
  isLikeShelfError,
  isNotFoundError,
  maybeUniqueConstraintViolation,
  rethrowIfClientError,
  throwIfAssetQuantityOverAllocation,
} from "~/utils/error";
import { getRedirectUrlFromRequest } from "~/utils/http";
import { getCurrentSearchParams } from "~/utils/http.server";
import { id } from "~/utils/id/id.server";
import { detectImageFormat } from "~/utils/image-format.server";
import * as importImageCacheServer from "~/utils/import.image-cache.server";
import type { CachedImage } from "~/utils/import.image-cache.server";
import { getParamsValues } from "~/utils/list";
import { Logger } from "~/utils/logger";
import {
  wrapUserLinkForNote,
  wrapCustodianForNote,
  wrapAssetWithCountForNote,
  wrapLinkForNote,
  wrapNameForNote,
} from "~/utils/markdoc-wrappers";
import { isValidImageUrl } from "~/utils/misc";
import { threeDaysFromNow } from "~/utils/one-week-from-now";
import {
  assertAssetModelBelongsToOrg,
  assertAssetsAreNotArchived,
  assertAssetsBelongToOrg,
  assertCategoryBelongsToOrg,
  assertCustomFieldsBelongToOrg,
  assertKitsBelongToOrg,
  assertLocationBelongsToOrg,
  assertTagsBelongToOrg,
  assertTeamMemberBelongsToOrg,
  userCanReinstateAssets,
} from "~/utils/org-validation.server";
import type { RoleAccess } from "~/utils/permissions/role-access";
import {
  createSignedUrl,
  parseFileFormData,
  uploadImageFromUrl,
} from "~/utils/storage.server";
import type { UserNameFields } from "~/utils/user";
import { resolveTeamMemberName, resolveUserDisplayName } from "~/utils/user";
import { lockAssetsForArchiveGuard } from "./archive-lock.server";
import { formatModelShortfallMessage } from "./archive-shortfall";
import type { ModelReservationShortfall } from "./archive-shortfall";
import { resolveAssetIdsForBulkOperation } from "./bulk-operations-helper.server";
import { setCustodyDrivenAssetStatus } from "./custody-status.server";
import { assetIndexFields } from "./fields";
import { removeImageFilesOfDeletedAssets } from "./image-files.server";
import { validateContentImportRows } from "./import-preflight.server";
import {
  LAST_AUDIT_DATE_COLUMN,
  canQueryLastAuditDate,
} from "./last-audit-date-access";
import type { LastAuditDateAccess } from "./last-audit-date-access";
import {
  buildAssetListWhere,
  resolveAssetListFilters,
} from "./list-where.server";
import type { AssetListFilters } from "./list-where.server";
import type {
  MoveAssetLocationUnitsArgs,
  MoveUnitsResult,
  PlaceUnplacedUnitsArgs,
  PlaceUnplacedUnitsResult,
} from "./move-units.types";
import { validateQtyTrackedFields } from "./qty-validation.server";
import {
  buildAdvancedAssetsQuery,
  generateWhereClause,
  parseFiltersWithHierarchy,
  parseSortingOptions,
} from "./query.server";
import { custodySearchScopeFor } from "./search-union.server";
import type { CustodySearchScope } from "./search-union.server";
import { getNextSequentialId } from "./sequential-id.server";
import type {
  AdvancedIndexAsset,
  AdvancedIndexQueryResult,
  CreateAssetFromContentImportPayload,
  ShelfAssetCustomFieldValueType,
  UpdateAssetPayload,
} from "./types";
import type { AllowedCustodianFilterIds } from "./utils.server";
import {
  getLocationUpdateNoteContent,
  getCustomFieldUpdateNoteContent,
  detectPotentialChanges,
  detectCustomFieldChanges,
  planCustomFieldValueWrites,
  type CustomFieldChangeInfo,
  getArchivedFilterFromParams,
  type ArchivedFilter,
} from "./utils.server";
import { recordEvent, recordEvents } from "../activity-event/service.server";
import type { FieldChangeEventInput } from "../activity-event/types";
import type { Column } from "../asset-index-settings/helpers";
import {
  createAssetModelsIfNotExists,
  resolveImportedAssetModel,
  getAssetModel,
} from "../asset-model/service.server";
import { cancelAssetReminderScheduler } from "../asset-reminder/scheduler.server";
import { createSystemBookingNotes } from "../booking-note/service.server";
import { ASSET_EDIT_ADJUSTMENT_NOTE } from "../consumption-log/constants";
import {
  checkAndNotifyLowStock,
  syncLowStockMarkers,
} from "../consumption-log/low-stock.server";
import { lockAssetForQuantityUpdate } from "../consumption-log/quantity-lock.server";
import { createConsumptionLog } from "../consumption-log/service.server";
import { emptyStockState } from "../consumption-log/stock-ledger";
import {
  readStockState,
  recordStockChanges,
} from "../consumption-log/stock-ledger.server";
import { createKitsIfNotExists } from "../kit/service.server";
import type { AssetLocationMove } from "../location-note/service.server";
import {
  createAssetLocationMoveNotes,
  createSystemLocationNote,
  firstPlacementMove,
  placementChangeMoves,
} from "../location-note/service.server";
import {
  buildAssetModelChangeNote,
  buildAvailableToBookChangeNote,
  resolveUserLink,
} from "../note/helpers.server";
import {
  createAssetCategoryChangeNote,
  createAssetModelChangeNote,
  createAssetDescriptionChangeNote,
  createAssetNameChangeNote,
  createAssetQuantityChangeNote,
  createAssetValuationChangeNote,
  createNote,
  createNotes,
  createTagChangeNoteIfNeeded,
  type TagSummary,
} from "../note/service.server";
import { USER_NAME_SELECT } from "../user/fields";
import { getUserByID } from "../user/service.server";

const label: ErrorLabel = "Assets";

const assetDb = db.asset as unknown as Prisma.TransactionClient["asset"];

const ASSET_BEFORE_UPDATE_SELECT = Prisma.validator<Prisma.AssetSelect>()({
  title: true,
  description: true,
  preferredBarcodeId: true,
  assetModel: { select: { id: true, name: true } },
  category: {
    select: {
      id: true,
      name: true,
      color: true,
    },
  },
  valuation: true,
  quantity: true,
  minQuantity: true,
  consumptionType: true,
  unitOfMeasure: true,
  organization: {
    select: {
      currency: true,
    },
  },
  tags: {
    select: {
      id: true,
      name: true,
    },
  },
});

async function fetchAssetBeforeUpdate({
  id,
  organizationId,
  shouldFetch,
}: {
  id: Asset["id"];
  organizationId: Asset["organizationId"];
  shouldFetch: boolean;
}) {
  if (!shouldFetch) {
    return null;
  }

  return assetDb.findUnique({
    where: { id, organizationId },
    select: ASSET_BEFORE_UPDATE_SELECT,
  });
}

export async function setKitCustodyAfterAssetImport({
  data,
  kits,
  teamMembers,
  userId,
  organizationId,
}: {
  data: CreateAssetFromContentImportPayload[];
  kits: Record<string, Kit>;
  teamMembers: Record<string, TeamMember>;
  userId: string;
  organizationId: string;
}) {
  const kitIdsByCustodian = new Map<
    string,
    { custodianName: string; kitIds: Set<string> }
  >();

  for (const asset of data) {
    const kitName = asset.kit?.trim();
    const custodianName = asset.custodian?.trim();
    if (!kitName || !custodianName) continue;

    const kit = kits[kitName];
    const teamMember = teamMembers[custodianName];
    if (!kit || !teamMember) continue;

    const existing = kitIdsByCustodian.get(teamMember.id);
    if (existing) {
      existing.kitIds.add(kit.id);
    } else {
      kitIdsByCustodian.set(teamMember.id, {
        custodianName: teamMember.name,
        kitIds: new Set([kit.id]),
      });
    }
  }

  for (const [custodianId, { custodianName, kitIds }] of kitIdsByCustodian) {
    await bulkAssignKitCustody({
      kitIds: [...kitIds],
      organizationId,
      custodianId,
      custodianName,
      userId,
      allowedTeamMemberIds: "all",
    });
  }
}

export async function validateKitCustodyConflicts({
  data,
  organizationId,
}: {
  data: CreateAssetFromContentImportPayload[];
  organizationId: Organization["id"];
}) {
  const conflictCandidates = data
    .map((asset) => ({
      title: asset.title,
      kit: asset.kit?.trim(),
      custodian: asset.custodian?.trim(),
    }))
    .filter((asset) => asset.kit && asset.custodian);

  if (conflictCandidates.length === 0) {
    return;
  }

  const kitNames = [
    ...new Set(conflictCandidates.map((asset) => asset.kit)),
  ].filter(Boolean) as string[];

  const existingKitsRaw = await db.kit.findMany({
    where: {
      name: { in: kitNames },
      organizationId,
    },
    select: {
      id: true,
      name: true,
      custody: {
        select: {
          id: true,
          custodian: {
            select: {
              name: true,
            },
          },
        },
      },
      assetKits: {
        select: {
          asset: { select: { id: true } },
        },
      },
    },
  });

  const existingKits = existingKitsRaw.map((kit) => ({
    ...kit,
    assets: kit.assetKits.map((ak) => ak.asset),
  }));

  const conflicts: Array<{
    asset: string;
    custodian: string;
    kit: string;
    issue: string;
  }> = [];
  const existingKitsMap = new Map(existingKits.map((kit) => [kit.name, kit]));

  const kitToCustodiansMap = new Map<string, Set<string>>();
  for (const asset of conflictCandidates) {
    if (!kitToCustodiansMap.has(asset.kit!)) {
      kitToCustodiansMap.set(asset.kit!, new Set());
    }
    kitToCustodiansMap.get(asset.kit!)!.add(asset.custodian!);
  }

  for (const [kitName, custodians] of kitToCustodiansMap) {
    if (custodians.size > 1) {
      const custodiansArray = Array.from(custodians);
      const assetsForThisKit = conflictCandidates.filter(
        (asset) => asset.kit === kitName
      );

      for (const asset of assetsForThisKit) {
        conflicts.push({
          asset: asset.title,
          custodian: asset.custodian!,
          kit: asset.kit!,
          issue: `Kit has assets with multiple custodians: ${custodiansArray.join(
            ", "
          )}`,
        });
      }
    }
  }

  for (const asset of conflictCandidates) {
    const existingKit = existingKitsMap.get(asset.kit!);

    if (existingKit) {
      if (!existingKit.custody && existingKit.assets.length > 0) {
        conflicts.push({
          asset: asset.title,
          custodian: asset.custodian!,
          kit: asset.kit!,
          issue: `Kit exists without custody but has ${
            existingKit.assets.length
          } existing asset${existingKit.assets.length === 1 ? "" : "s"}`,
        });
      } else if (existingKit.custody) {
        conflicts.push({
          asset: asset.title,
          custodian: asset.custodian!,
          kit: asset.kit!,
          issue: `Kit already has a custodian (${existingKit.custody.custodian.name}). Importing custody for kits that already have a custodian is not allowed`,
        });
      }
    }
  }

  if (conflicts.length > 0) {
    throw new ShelfError({
      cause: null,
      message:
        "Some rows have conflicting kit custody assignments. See the issue on each row.",
      additionalData: {
        kitCustodyConflicts: conflicts,
      },
      label: "Assets",
      status: 400,
      shouldBeCaptured: false,
    });
  }
}

type AssetWithInclude<T extends Prisma.AssetInclude | undefined> =
  T extends Prisma.AssetInclude
    ? Prisma.AssetGetPayload<{ include: T }>
    : Asset;

export async function getAsset<T extends Prisma.AssetInclude | undefined>({
  id,
  organizationId,
  userOrganizations,
  request,
  include,
}: Pick<Asset, "id"> & {
  organizationId: Asset["organizationId"];
  userOrganizations?: Pick<UserOrganization, "organizationId">[];
  request?: Request;
  include?: T;
}): Promise<AssetWithInclude<T>> {
  try {
    const otherOrganizationIds = userOrganizations?.map(
      (org) => org.organizationId
    );

    const asset = await assetDb.findFirstOrThrow({
      where: {
        OR: [
          { id, organizationId },
          ...(userOrganizations?.length
            ? [{ id, organizationId: { in: otherOrganizationIds } }]
            : []),
        ],
      },
      include: { ...include },
    });

    if (
      userOrganizations?.length &&
      asset.organizationId !== organizationId &&
      otherOrganizationIds?.includes(asset.organizationId)
    ) {
      const redirectTo =
        typeof request !== "undefined"
          ? getRedirectUrlFromRequest(request)
          : undefined;

      throw new ShelfError({
        cause: null,
        title: "Asset not found",
        message: "",
        additionalData: {
          model: "asset",
          organization: userOrganizations.find(
            (org) => org.organizationId === asset.organizationId
          ),
          redirectTo,
        },
        label,
        status: 404,
        shouldBeCaptured: false,
      });
    }

    return asset as AssetWithInclude<T>;
  } catch (cause) {
    const isShelfError = isLikeShelfError(cause);
    throw new ShelfError({
      cause,
      title: "Asset not found",
      message:
        "The asset you are trying to access does not exist or you do not have permission to access it.",
      additionalData: {
        id,
        organizationId,
        ...(isShelfError ? cause.additionalData : {}),
      },
      label,
      shouldBeCaptured: isShelfError
        ? cause.shouldBeCaptured
        : !isNotFoundError(cause),
    });
  }
}

const unavailableBookingStatuses = [
  BookingStatus.RESERVED,
  BookingStatus.ONGOING,
  BookingStatus.OVERDUE,
];

export async function getAssets(
  params: AssetListFilters & {
    page: number;
    orderBy: SortingOptions;
    orderDirection: SortingDirection;
    perPage?: number;
    extraInclude?: Prisma.AssetInclude;
  }
) {
  const {
    orderBy,
    orderDirection,
    page = 1,
    perPage = 8,
    bookingFrom,
    bookingTo,
    extraInclude,
  } = params;

  try {
    const skip = page > 1 ? (page - 1) * perPage : 0;
    const take = perPage >= 1 && perPage <= 100 ? perPage : 20;

    const where = await buildAssetListWhere(params);

    const fetchAssetsForWhere = (assetWhere: Prisma.AssetWhereInput) =>
      Promise.all([
        assetDb.findMany({
          skip,
          take,
          where: assetWhere,
          include: {
            ...assetIndexFields({
              bookingFrom,
              bookingTo,
              unavailableBookingStatuses,
            }),
            ...extraInclude,
          },
          orderBy: [
            { [orderBy]: orderDirection },
            ...(orderBy !== "id" ? [{ id: "asc" as const }] : []),
          ],
        }),
        assetDb.count({ where: assetWhere }),
      ]);

    const [assets, totalAssets] = await fetchAssetsForWhere(where);

    return { assets, totalAssets };
  } catch (cause) {
    rethrowIfClientError(cause);
    throw new ShelfError({
      cause,
      message: "Something went wrong while fetching assets",
      additionalData: { ...params },
      label,
    });
  }
}

export async function getAdvancedPaginatedAndFilterableAssets({
  request,
  organizationId,
  settings,
  filters = "",
  takeAll = false,
  assetIds,
  getBookings = false,
  canUseBarcodes = false,
  bookableScope = null,
  preParsedFilters,
  timeZone = "UTC",
  honorArchivedView = false,
  archivedFilter,
  lastAuditDateAccess = "hidden",
  includeHiddenColumns = false,
  custodySearchScope,
}: {
  request: LoaderFunctionArgs["request"];
  organizationId: Organization["id"];
  settings: AssetIndexSettings;
  custodySearchScope: CustodySearchScope;
  filters?: string;
  takeAll?: boolean;
  assetIds?: string[];
  getBookings?: boolean;
  canUseBarcodes?: boolean;
  bookableScope?: BookableListScope | null;
  preParsedFilters?: Filter[];
  timeZone?: string;
  honorArchivedView?: boolean;
  archivedFilter?: ArchivedFilter;
  lastAuditDateAccess?: LastAuditDateAccess;
  includeHiddenColumns?: boolean;
}) {
  const currentFilterParams = new URLSearchParams(filters || "");
  const searchParams = filters
    ? currentFilterParams
    : getCurrentSearchParams(request);
  const paramsValues = getParamsValues(searchParams);
  const { page, perPageParam, search } = paramsValues;
  const cookie = await updateCookieWithPerPage(request, perPageParam);
  const { perPage } = cookie;

  const lowStockOnly = searchParams.get("lowStockOnly") === "true";

  const settingColumns = settings?.columns as Column[];

  const isUpcomingBookingsColumnVisible =
    settings.mode === "ADVANCED" &&
    settingColumns?.some(
      (col) => col.name === "upcomingBookings" && col.visible
    );

  try {
    const take = Math.min(Math.max(perPage, 1), 100);
    const skip = page > 1 ? (page - 1) * take : 0;
    const canQueryAuditDate = canQueryLastAuditDate(lastAuditDateAccess);
    const allParsedFilters =
      preParsedFilters ??
      (await parseFiltersWithHierarchy(
        filters,
        settingColumns,
        organizationId
      ));
    const parsedFilters = canQueryAuditDate
      ? allParsedFilters
      : allParsedFilters.filter((f) => f.name !== LAST_AUDIT_DATE_COLUMN);

    const whereClause = generateWhereClause(
      organizationId,
      search ? { text: search, custodySearchScope } : null,
      parsedFilters,
      assetIds,
      bookableScope,
      timeZone,
      lowStockOnly,
      archivedFilter ??
        (honorArchivedView
          ? getArchivedFilterFromParams(searchParams)
          : "active")
    );
    const sortByValues = searchParams
      .getAll("sortBy")
      .filter(
        (spec) =>
          canQueryAuditDate || spec.split(":")[0] !== LAST_AUDIT_DATE_COLUMN
      );
    const { orderByInner, customFieldSortings } =
      parseSortingOptions(sortByValues);
    const isLastAuditDateColumnVisible = settingColumns?.some(
      (col) => col.name === LAST_AUDIT_DATE_COLUMN && col.visible
    );
    const paginationClause = takeAll
      ? Prisma.empty
      : Prisma.sql`LIMIT ${take} OFFSET ${skip}`;

    const query = buildAdvancedAssetsQuery({
      whereClause,
      orderByInner,
      customFieldSortings,
      sortBy: sortByValues,
      parsedFilters,
      lowStockOnly,
      withBookings: getBookings || isUpcomingBookingsColumnVisible,
      withBarcodes: canUseBarcodes,
      withLastAuditDate:
        canQueryAuditDate &&
        (Boolean(isLastAuditDateColumnVisible) || includeHiddenColumns),
      paginationClause,
    });

    const result = await withPrismaRetry(
      () => db.$queryRaw<AdvancedIndexQueryResult>(query),
      { operationIsRead: true }
    );
    const totalAssets = result[0].total_count;
    const assets: AdvancedIndexAsset[] = result[0].assets;
    const totalPages = Math.ceil(totalAssets / take);
    return {
      search,
      totalAssets,
      perPage: take,
      page,
      assets,
      totalPages,
      cookie,
    };
  } catch (cause) {
    rethrowIfClientError(cause);
    throw new ShelfError({
      cause,
      message: "Failed to fetch paginated and filterable assets",
      additionalData: {
        organizationId,
        paramsValues,
      },
      label,
    });
  }
}

type CreatedAssetWithPlacement = {
  id: string;
  title: string;
  type: AssetType;
  unitOfMeasure: string | null;
  assetLocations?: {
    quantity: number;
    location: { id: string; name: string } | null;
  }[];
  user?: (UserNameFields & { id: string }) | null;
};

function firstPlacementNotes(
  assets: CreatedAssetWithPlacement[]
): Parameters<typeof createAssetLocationMoveNotes>[0] | null {
  const moves = assets.flatMap((asset): AssetLocationMove[] => {
    const placement = asset.assetLocations?.[0];
    if (!placement?.location) return [];
    return [firstPlacementMove(asset, placement.location, placement.quantity)];
  });
  const actor = assets.find((asset) => asset.user)?.user;
  return moves.length > 0 && actor ? { moves, actor } : null;
}

export function buildAssetKitCreateData({
  kitId,
  organizationId,
  type,
  quantity,
}: {
  kitId: string;
  organizationId: string;
  type?: AssetType | null;
  quantity?: number | null;
}): Pick<Prisma.AssetCreateInput, "assetKits"> {
  return {
    assetKits: {
      create: {
        kit: { connect: { id: kitId } },
        organization: { connect: { id: organizationId } },
        quantity:
          type === AssetType.QUANTITY_TRACKED && quantity ? quantity : 1,
      },
    },
  };
}

export async function createAsset({
  title,
  description,
  userId,
  kitId,
  categoryId,
  locationId,
  qrId,
  tags,
  custodian,
  customFieldsValues,
  organizationId,
  valuation,
  availableToBook = true,
  mainImage,
  mainImageExpiration,
  barcodes,
  id: assetId,
  type,
  quantity,
  minQuantity,
  consumptionType,
  unitOfMeasure,
  assetModelId,
  writeLocationNote = true,
}: Pick<
  Asset,
  "description" | "title" | "categoryId" | "userId" | "valuation"
> & {
  kitId?: Kit["id"];
  qrId?: Qr["id"];
  locationId?: Location["id"];
  tags?: { set: { id: string }[] };
  custodian?: TeamMember["id"];
  customFieldsValues?: ShelfAssetCustomFieldValueType[];
  barcodes?: { type: BarcodeType; value: string; existingId?: string }[];
  organizationId: Organization["id"];
  availableToBook?: Asset["availableToBook"];
  id?: Asset["id"];
  mainImage?: Asset["mainImage"];
  mainImageExpiration?: Asset["mainImageExpiration"];
  type?: Asset["type"];
  quantity?: Asset["quantity"];
  minQuantity?: Asset["minQuantity"];
  consumptionType?: Asset["consumptionType"];
  unitOfMeasure?: Asset["unitOfMeasure"];
  assetModelId?: string;
  writeLocationNote?: boolean;
}) {
  if (isQuantityTracked(type)) {
    if (!quantity || quantity <= 0) {
      throw new ShelfError({
        cause: null,
        message: "Quantity is required for quantity-tracked assets",
        label,
        status: 400,
      });
    }
    if (!consumptionType) {
      throw new ShelfError({
        cause: null,
        message: "Consumption type is required for quantity-tracked assets",
        label,
        status: 400,
      });
    }
    if (assetModelId) {
      throw new ShelfError({
        cause: null,
        title: "Asset model not allowed",
        message:
          "Asset models can only be linked to individually tracked assets. Remove the model or change the tracking method to INDIVIDUAL.",
        label,
        status: 400,
        shouldBeCaptured: false,
      });
    }
  }

  let attempts = 0;
  const maxAttempts = 3;

  while (attempts < maxAttempts) {
    try {
      const sequentialId = await getNextSequentialId(organizationId);

      const user = {
        connect: {
          id: userId,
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
        (qr.organizationId === organizationId || !qr.organizationId) &&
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

      const data: Prisma.AssetCreateInput = {
        id: assetId,
        title,
        description,
        sequentialId,
        user,
        qrCodes,
        valuation,
        organization,
        availableToBook,
        mainImage,
        mainImageExpiration,
        type,
        quantity,
        minQuantity,
        consumptionType,
        unitOfMeasure,
      };

      const hasKit = Boolean(kitId && kitId !== "uncategorized");
      if (hasKit) {
        Object.assign(
          data,
          buildAssetKitCreateData({
            kitId: kitId!,
            organizationId,
            type,
            quantity,
          })
        );
      }

      const hasCategory = Boolean(categoryId && categoryId !== "uncategorized");
      if (hasCategory) {
        Object.assign(data, {
          category: {
            connect: {
              id: categoryId,
            },
          },
        });
      }

      if (assetModelId) {
        await assertAssetModelBelongsToOrg({ assetModelId, organizationId });
        Object.assign(data, {
          assetModel: {
            connect: {
              id: assetModelId,
            },
          },
        });
      }

      if (tags && tags?.set?.length > 0) {
        Object.assign(data, {
          tags: {
            connect: tags?.set,
          },
        });
      }

      if (custodian) {
        Object.assign(data, {
          custody: {
            create: {
              custodian: {
                connect: {
                  id: custodian,
                },
              },
              ...(type === AssetType.QUANTITY_TRACKED && locationId
                ? { location: { connect: { id: locationId } } }
                : {}),
            },
          },
          status: AssetStatus.IN_CUSTODY,
        });
      }

      let customFieldIdsToValidate: string[] = [];

      if (customFieldsValues && customFieldsValues.length > 0) {
        const customFieldValuesToAdd = customFieldsValues.filter(
          (cf) => !!cf.value
        );

        customFieldIdsToValidate = customFieldValuesToAdd
          .map(({ id }) => id)
          .filter(Boolean);

        Object.assign(data, {
          customFields: {
            create: customFieldValuesToAdd?.map(
              ({ id, value }) =>
                id &&
                value && {
                  value,
                  customFieldId: id,
                }
            ),
          },
        });
      }

      const reusedBarcodeIdsByType = new Map<BarcodeType, string[]>();

      const newBarcodes: { type: BarcodeType; value: string }[] = [];

      if (barcodes && barcodes.length > 0) {
        const barcodesToAdd = barcodes.filter(
          (barcode) => !!barcode.value && !!barcode.type
        );

        if (barcodesToAdd.length > 0) {
          const reusedBarcodes = barcodesToAdd.filter((b) => b.existingId);
          reusedBarcodes.forEach(({ type, existingId }) => {
            reusedBarcodeIdsByType.set(type, [
              ...(reusedBarcodeIdsByType.get(type) ?? []),
              existingId!,
            ]);
          });

          const barcodesToConnect = reusedBarcodes.map((b) => ({
            id: b.existingId!,
          }));

          newBarcodes.push(...barcodesToAdd.filter((b) => !b.existingId));

          const barcodesToCreate = newBarcodes.map(({ type, value }) => ({
            type,
            value: normalizeBarcodeValue(type, value),
            organizationId,
          }));

          const barcodeRelationData: any = {};

          if (barcodesToConnect.length > 0) {
            barcodeRelationData.connect = barcodesToConnect;
          }

          if (barcodesToCreate.length > 0) {
            barcodeRelationData.create = barcodesToCreate;
          }

          if (Object.keys(barcodeRelationData).length > 0) {
            Object.assign(data, { barcodes: barcodeRelationData });
          }
        }
      }

      const asset = await db.$transaction(async (tx) => {
        await assertCustomFieldsBelongToOrg(
          { customFieldIds: customFieldIdsToValidate, organizationId },
          tx
        );

        if (hasKit) {
          await assertKitsBelongToOrg({ kitIds: [kitId!], organizationId }, tx);
        }

        if (hasCategory) {
          await assertCategoryBelongsToOrg(
            { categoryId: categoryId!, organizationId },
            tx
          );
        }

        if (locationId) {
          await assertLocationBelongsToOrg({ locationId, organizationId }, tx);
        }

        if (tags?.set?.length) {
          await assertTagsBelongToOrg(
            { tagIds: tags.set.map((tag) => tag.id), organizationId },
            tx
          );
        }

        for (const [type, ids] of reusedBarcodeIdsByType) {
          await tx.barcode.updateMany({
            where: { id: { in: ids }, organizationId },
            data: { type },
          });
        }

        if (newBarcodes.length > 0) {
          await releaseUnattachedBarcodes(tx, {
            barcodes: newBarcodes,
            organizationId,
            keepIds: [...reusedBarcodeIdsByType.values()].flat(),
          });
        }

        const created = await tx.asset.create({
          data,
          include: {
            assetLocations: { include: { location: true } },
            user: true,
            custody: true,
          },
        });

        if (locationId) {
          await tx.assetLocation.create({
            data: {
              assetId: created.id,
              locationId,
              organizationId,
              quantity:
                type === AssetType.QUANTITY_TRACKED && quantity ? quantity : 1,
            },
          });
        }

        if (type === AssetType.QUANTITY_TRACKED && quantity) {
          await recordStockChanges(tx, {
            organizationId,
            userId,
            changes: [
              {
                assetId: created.id,
                before: emptyStockState(),
                events: [{ category: "INITIAL", change: quantity, locationId }],
              },
            ],
          });
        }

        await recordEvent(
          {
            organizationId,
            actorUserId: userId,
            action: "ASSET_CREATED",
            entityType: "ASSET",
            entityId: created.id,
            assetId: created.id,
          },
          tx
        );

        if (locationId) {
          await recordEvent(
            {
              organizationId,
              actorUserId: userId,
              action: "ASSET_LOCATION_CHANGED",
              entityType: "ASSET",
              entityId: created.id,
              assetId: created.id,
              locationId,
              field: "locationId",
              fromValue: null,
              toValue: locationId,
              meta: assetQtyMeta(
                { type: type ?? AssetType.INDIVIDUAL },
                quantity
              ),
            },
            tx
          );
        }

        return locationId
          ? tx.asset.findUniqueOrThrow({
              where: { id: created.id },
              include: {
                assetLocations: { include: { location: true } },
                user: true,
                custody: true,
              },
            })
          : created;
      }, LONG_TRANSACTION_OPTIONS);

      const locationNotes = writeLocationNote
        ? firstPlacementNotes([asset])
        : null;
      if (locationNotes) await createAssetLocationMoveNotes(locationNotes);

      return asset;
    } catch (cause) {
      rethrowIfClientError(cause);

      if (cause instanceof Error && "code" in cause && cause.code === "P2002") {
        const prismaError = cause as any;
        const target = prismaError.meta?.target;

        if (
          target &&
          target.includes("sequentialId") &&
          attempts < maxAttempts - 1
        ) {
          attempts++;
          continue;
        }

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

      throw maybeUniqueConstraintViolation(cause, "Asset", {
        additionalData: { userId, organizationId },
      });
    }
  }

  throw new ShelfError({
    cause: null,
    message:
      "Failed to create asset after maximum retry attempts for sequential ID generation",
    label: "Assets",
    additionalData: { userId, organizationId, maxAttempts },
  });
}

export const BULK_CREATE_MAX = 100;

const BULK_NAME_TEMPLATE_TOKEN = /\{i\}/g;

export function renderBulkAssetTitle(
  template: string,
  indexValue: number
): string {
  if (template.includes("{i}")) {
    return template
      .replace(BULK_NAME_TEMPLATE_TOKEN, String(indexValue))
      .trim();
  }
  return `${template.trim()} ${indexValue}`.trim();
}

export async function bulkCreateAssetsFromModel({
  assetModelId,
  count,
  nameTemplate,
  startNumber = 1,
  organizationId,
  userId,
  categoryId,
  valuation,
  description,
  locationId,
  kitId,
  tags,
  customFieldsValues,
  mainImage,
  mainImageExpiration,
  availableToBook,
}: {
  assetModelId: string;
  count: number;
  nameTemplate: string;
  startNumber?: number;
  organizationId: Organization["id"];
  userId: User["id"];
  categoryId?: Category["id"];
  valuation?: number | null;
  description?: string | null;
  locationId?: Location["id"];
  kitId?: Kit["id"];
  tags?: { set: { id: string }[] };
  customFieldsValues?: ShelfAssetCustomFieldValueType[];
  mainImage?: Asset["mainImage"];
  mainImageExpiration?: Asset["mainImageExpiration"];
  availableToBook?: boolean;
}): Promise<{
  createdAssetIds: Asset["id"][];
  failedAt?: number;
  error?: ShelfError;
}> {

  if (!Number.isInteger(count) || count < 2 || count > BULK_CREATE_MAX) {
    throw new ShelfError({
      cause: null,
      title: "Invalid count",
      message: `Asset count must be a whole number between 2 and ${BULK_CREATE_MAX}.`,
      label,
      status: 400,
      shouldBeCaptured: false,
      additionalData: { count, max: BULK_CREATE_MAX },
    });
  }

  if (!Number.isInteger(startNumber) || startNumber < 0) {
    throw new ShelfError({
      cause: null,
      title: "Invalid start number",
      message: "Start number must be a non-negative whole number.",
      label,
      status: 400,
      shouldBeCaptured: false,
      additionalData: { startNumber },
    });
  }

  const rawTemplate = (nameTemplate ?? "").toString();
  const I_TOKEN_PLACEHOLDER = "I_TOKEN";
  const protectedTemplate = rawTemplate.replace(/\{i\}/g, I_TOKEN_PLACEHOLDER);
  const strippedTemplate = protectedTemplate.replace(/[{%}]/g, "");
  const sanitisedTemplate = strippedTemplate.replace(
    new RegExp(I_TOKEN_PLACEHOLDER, "g"),
    "{i}"
  );
  const trimmedTemplate = sanitisedTemplate.trim();
  if (!trimmedTemplate || trimmedTemplate === "{i}") {
    throw new ShelfError({
      cause: null,
      title: "Invalid name template",
      message:
        'Name template must include some text alongside the {i} number token (e.g. "Battery {i}").',
      label,
      status: 400,
      shouldBeCaptured: false,
    });
  }

  const titles = Array.from({ length: count }, (_, i) =>
    renderBulkAssetTitle(trimmedTemplate, startNumber + i)
  );
  if (titles.some((t) => t.length === 0)) {
    throw new ShelfError({
      cause: null,
      title: "Invalid name template",
      message:
        "The name template produced an empty title for one or more assets.",
      label,
      status: 400,
      shouldBeCaptured: false,
    });
  }
  if (new Set(titles).size !== titles.length) {
    throw new ShelfError({
      cause: null,
      title: "Duplicate titles",
      message:
        "The name template produced duplicate titles within the batch. Include {i} so each asset gets a distinct name.",
      label,
      status: 400,
      shouldBeCaptured: false,
    });
  }


  await assertAssetModelBelongsToOrg({ assetModelId, organizationId });

  if (locationId) {
    await assertLocationBelongsToOrg({ locationId, organizationId });
  }

  if (tags?.set && tags.set.length > 0) {
    await assertTagsBelongToOrg({
      tagIds: tags.set.map((t) => t.id),
      organizationId,
    });
  }

  const model = await getAssetModel({ id: assetModelId, organizationId });
  const resolvedCategoryId: string | null =
    categoryId ?? model.defaultCategoryId ?? null;
  const resolvedValuation: number | null =
    valuation ?? model.defaultValuation ?? null;


  const created: CreatedAssetWithPlacement[] = [];
  const createdAssetIds: Asset["id"][] = [];
  const writeLocationNotes = async () => {
    const locationNotes = firstPlacementNotes(created);
    if (locationNotes) await createAssetLocationMoveNotes(locationNotes);
  };
  for (let i = 0; i < titles.length; i++) {
    const title = titles[i];
    try {
      const asset = await createAsset({
        title,
        description: description ?? null,
        userId,
        organizationId,
        assetModelId,
        categoryId: resolvedCategoryId,
        valuation: resolvedValuation,
        kitId,
        locationId,
        tags,
        customFieldsValues,
        mainImage,
        mainImageExpiration,
        availableToBook: availableToBook ?? true,
        type: AssetType.INDIVIDUAL,
        writeLocationNote: false,
      });
      created.push(asset);
      createdAssetIds.push(asset.id);
    } catch (cause) {
      const error = isLikeShelfError(cause)
        ? (cause as ShelfError)
        : new ShelfError({
            cause,
            title: "Bulk create failed",
            message:
              "Something went wrong while creating one of the assets in the batch. Earlier assets in the batch were saved successfully.",
            label,
            additionalData: {
              assetModelId,
              organizationId,
              failedAtIndex: i,
            },
          });
      await writeLocationNotes();
      return { createdAssetIds, failedAt: i, error };
    }
  }

  await writeLocationNotes();
  return { createdAssetIds };
}

function resolveNewLocationQuantity(
  asset: { type: AssetType; quantity: number | null },
  submitted?: number
): number {
  if (asset.type !== AssetType.QUANTITY_TRACKED) return 1;
  if (typeof submitted === "number") return submitted;
  return asset.quantity ?? 1;
}

export async function updateAsset({
  title,
  description,
  mainImage,
  mainImageExpiration,
  thumbnailImage,
  categoryId,
  assetModelId,
  tags,
  id,
  newLocationId,
  currentLocationId,
  newLocationQuantity,
  userId,
  valuation,
  customFieldsValues: customFieldsValuesFromForm,
  barcodes,
  preferredBarcodeId,
  organizationId,
  request,
  quantity,
  minQuantity,
  consumptionType,
  unitOfMeasure,
}: UpdateAssetPayload) {
  try {
    await assertAssetsAreNotArchived({
      assetIds: [id],
      organizationId,
      actorUserId: userId,
    });

    const isChangingLocation = newLocationId !== currentLocationId;
    const isSettingNewQuantity = newLocationQuantity != null;
    const shouldUpdatePlacement = isChangingLocation || isSettingNewQuantity;

    let assetForValidation: {
      type: AssetType;
      quantity: number | null;
    } | null = null;
    if (shouldUpdatePlacement) {
      const assetWithKit = await assetDb.findUnique({
        where: { id, organizationId },
        select: {
          type: true,
          quantity: true,
          assetKits: {
            select: { kit: { select: { id: true, name: true } } },
          },
        },
      });

      const parentKit = assetWithKit?.assetKits?.[0]?.kit;
      if (parentKit) {
        throw new ShelfError({
          cause: null,
          message: `This asset's location is managed by its parent kit "${parentKit.name}". Please update the kit's location instead.`,
          additionalData: {
            assetId: id,
            kitId: parentKit.id,
            kitName: parentKit.name,
          },
          label: "Assets",
          status: 400,
          shouldBeCaptured: false,
        });
      }
      assetForValidation = assetWithKit
        ? { type: assetWithKit.type, quantity: assetWithKit.quantity }
        : null;
    }

    if (
      isSettingNewQuantity &&
      newLocationId &&
      assetForValidation?.type === AssetType.QUANTITY_TRACKED
    ) {
      const totalQty = quantity ?? assetForValidation.quantity ?? 0;
      if (
        typeof newLocationQuantity === "number" &&
        newLocationQuantity > totalQty
      ) {
        throw new ShelfError({
          cause: null,
          title: "Quantity exceeds available pool",
          message: `Requested ${newLocationQuantity} but the asset has only ${totalQty} units total.`,
          additionalData: {
            assetId: id,
            newLocationQuantity,
            totalQty,
          },
          label: "Assets",
          status: 400,
          shouldBeCaptured: false,
        });
      }
    }

    const isTagUpdate = Boolean(tags?.set);

    const trackedFieldUpdates = Boolean(
      typeof title !== "undefined" ||
        typeof description !== "undefined" ||
        typeof categoryId !== "undefined" ||
        typeof valuation !== "undefined" ||
        typeof quantity !== "undefined" ||
        typeof minQuantity !== "undefined" ||
        typeof consumptionType !== "undefined" ||
        typeof unitOfMeasure !== "undefined" ||
        typeof preferredBarcodeId !== "undefined" ||
        typeof assetModelId !== "undefined"
    );

    const assetBeforeUpdate = await fetchAssetBeforeUpdate({
      id,
      organizationId,
      shouldFetch: trackedFieldUpdates || isTagUpdate,
    });

    const previousTags: TagSummary[] = isTagUpdate
      ? (assetBeforeUpdate?.tags ?? []).map((tag) => ({
          id: tag.id,
          name: tag.name ?? "",
        }))
      : [];

    const loadUserForNotes = createLoadUserForNotes(userId);

    const data: Prisma.AssetUpdateInput = {
      title,
      description,
      valuation,
      mainImage,
      mainImageExpiration,
      thumbnailImage,
      quantity,
      minQuantity,
      consumptionType,
      unitOfMeasure,
    };

    if (categoryId === "uncategorized") {
      Object.assign(data, {
        category: {
          disconnect: true,
        },
      });
    }

    if (categoryId && categoryId !== "uncategorized") {
      await getCategory({ id: categoryId, organizationId });
      Object.assign(data, {
        category: {
          connect: {
            id: categoryId,
          },
        },
      });
    }

    if (assetModelId === null) {
      Object.assign(data, {
        assetModel: {
          disconnect: true,
        },
      });
    } else if (assetModelId) {
      await assertAssetModelBelongsToOrg({
        assetModelId,
        organizationId,
      });

      const currentAsset = await assetDb.findUnique({
        where: { id, organizationId },
        select: { type: true },
      });
      if (currentAsset && currentAsset.type === AssetType.QUANTITY_TRACKED) {
        throw new ShelfError({
          cause: null,
          title: "Asset model not allowed",
          message:
            "Asset models can only be linked to individually tracked assets. This asset is tracked by quantity.",
          label,
          status: 400,
          shouldBeCaptured: false,
          additionalData: { assetId: id, assetModelId },
        });
      }
      Object.assign(data, {
        assetModel: {
          connect: {
            id: assetModelId,
          },
        },
      });
    }

    let newLocationRow: { id: string; name: string } | null = null;

    if (newLocationId) {
      const orgLocation = await db.location.findFirst({
        where: { id: newLocationId, organizationId },
        select: { id: true, name: true },
      });
      if (!orgLocation) {
        throw new ShelfError({
          cause: null,
          title: "Location not found",
          message:
            "The selected location does not exist or you don't have access to it.",
          additionalData: { newLocationId, organizationId },
          label,
          status: 404,
          shouldBeCaptured: false,
        });
      }
      newLocationRow = orgLocation;
    }

    if (isTagUpdate) {
      Object.assign(data, {
        tags,
      });
    }

    let currentCustomFieldsValuesWithFields: {
      id: string;
      customFieldId: string;
      value: any;
      customField: { id: string; name: string; type: any };
    }[] = [];

    if (customFieldsValuesFromForm && customFieldsValuesFromForm.length > 0) {
      currentCustomFieldsValuesWithFields =
        await db.assetCustomFieldValue.findMany({
          where: {
            assetId: id,
          },
          select: {
            id: true,
            customFieldId: true,
            value: true,
            customField: {
              select: {
                id: true,
                name: true,
                type: true,
              },
            },
          },
        });

      const customFieldValuesToAdd = customFieldsValuesFromForm.filter(
        (cf) => !!cf.value
      );

      await assertCustomFieldsBelongToOrg({
        customFieldIds: customFieldValuesToAdd
          .map(({ id }) => id)
          .filter(Boolean),
        organizationId,
      });

      const { toCreate, toUpdate, toRemoveFieldIds } =
        planCustomFieldValueWrites(
          currentCustomFieldsValuesWithFields,
          customFieldsValuesFromForm
        );

      Object.assign(data, {
        customFields: {
          ...(toCreate.length > 0 ? { create: toCreate } : {}),
          ...(toUpdate.length > 0
            ? {
                updateMany: toUpdate.map(({ valueId, value }) => ({
                  where: { id: valueId },
                  data: { value },
                })),
              }
            : {}),
          ...(toRemoveFieldIds.length > 0
            ? { deleteMany: { customFieldId: { in: toRemoveFieldIds } } }
            : {}),
        },
      });
    }

    const targetPreferred: string | null =
      preferredBarcodeId === null ||
      preferredBarcodeId === undefined ||
      preferredBarcodeId.length === 0
        ? null
        : preferredBarcodeId;

    if (preferredBarcodeId !== undefined && targetPreferred !== null) {
      const orgEntitlement = await db.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: { barcodesEnabled: true },
      });
      if (!orgEntitlement.barcodesEnabled) {
        throw new ShelfError({
          cause: null,
          message:
            "Per-asset preferred-barcode overrides require the alternative-barcodes add-on. " +
            "Enable the add-on or clear the override (leave it on workspace default).",
          additionalData: {
            assetId: id,
            organizationId,
            preferredBarcodeId: targetPreferred,
          },
          label,
          status: 403,
          shouldBeCaptured: false,
        });
      }

      const owned = await db.barcode.findFirst({
        where: {
          id: targetPreferred,
          assetId: id,
          organizationId,
        },
        select: { id: true },
      });
      let isMember = Boolean(owned);

      if (isMember && barcodes !== undefined) {
        isMember = barcodes.some(
          (bc) => typeof bc.id === "string" && bc.id === targetPreferred
        );
      }

      if (!isMember) {
        throw new ShelfError({
          cause: null,
          message:
            "The selected preferred barcode is not linked to this asset.",
          additionalData: {
            assetId: id,
            preferredBarcodeId: targetPreferred,
          },
          label,
          status: 400,
          shouldBeCaptured: false,
        });
      }
    }

    let locationChangeQuantity: number | null = null;
    let manualPlacementsBefore: Array<{
      location: { id: string; name: string };
      quantity: number;
    }> = [];
    let writtenPlacement: {
      location: { id: string; name: string };
      quantity: number;
    } | null = null;

    let quantityBeforeUpdate: number | null = null;
    let lockedAssetType: AssetType | null = null;
    let placementRehome: Awaited<
      ReturnType<typeof rehomeCustodyForPlacementChange>
    > | null = null;
    const asset = await db.$transaction(async (tx) => {
      if (isTagUpdate) {
        await assertTagsBelongToOrg(
          { tagIds: (tags?.set ?? []).map((tag) => tag.id), organizationId },
          tx
        );
      }

      let custodyBefore: Awaited<ReturnType<typeof loadCustodySources>> | null =
        null;
      let stockBefore: Awaited<ReturnType<typeof readStockState>> = null;

      if (quantity != null || shouldUpdatePlacement) {
        const locked = await lockAssetForQuantityUpdate(tx, id, organizationId);
        if (locked.type === AssetType.QUANTITY_TRACKED) {
          stockBefore = await readStockState(tx, {
            assetId: id,
            organizationId,
          });
        }
        if (quantity != null) {
          quantityBeforeUpdate = locked.quantity ?? 0;
          lockedAssetType = locked.type;
        }
        if (
          shouldUpdatePlacement &&
          locked.type === AssetType.QUANTITY_TRACKED
        ) {
          custodyBefore = await loadCustodySources(tx, {
            assetId: id,
            total: locked.quantity ?? 0,
          });
        }

        const effectiveTotal = quantity ?? locked.quantity ?? 0;

        if (
          locked.type === AssetType.QUANTITY_TRACKED &&
          quantity != null &&
          quantity < (locked.quantity ?? 0)
        ) {
          await assertAssetQuantityNotBelowReservations({
            assetId: id,
            organizationId,
            tx,
            newTotal: quantity,
            assetTitle: locked.title,
            unitOfMeasure: locked.unitOfMeasure,
          });
        }

        if (locked.type === AssetType.QUANTITY_TRACKED) {
          if (shouldUpdatePlacement) {
            const resultingManualSum = newLocationId
              ? resolveNewLocationQuantity(
                  { type: locked.type, quantity: effectiveTotal },
                  newLocationQuantity
                )
              : 0;

            if (resultingManualSum > effectiveTotal) {
              throw new ShelfError({
                cause: null,
                title: "Quantity exceeds available pool",
                message: `Cannot place ${resultingManualSum} ${
                  locked.unitOfMeasure || "units"
                } at this location — "${
                  locked.title
                }" will only have ${effectiveTotal} in total.`,
                additionalData: {
                  assetId: id,
                  organizationId,
                  resultingManualSum,
                  effectiveTotal,
                },
                label,
                status: 400,
                shouldBeCaptured: false,
              });
            }
          } else if (quantity != null && quantity < (locked.quantity ?? 0)) {
            await assertStockNotBelowManualPlacements({
              assetId: id,
              organizationId,
              tx,
              newTotal: quantity,
              assetTitle: locked.title,
              unitOfMeasure: locked.unitOfMeasure,
            });
          }
        }
      }

      const updated = await tx.asset.update({
        where: {
          id,
          organizationId,
          archivedAt: null,
        },
        data,
        include: {
          assetLocations: { include: { location: true } },
          tags: true,
          category: true,
          organization: true,
          assetModel: { select: { id: true, name: true } },
        },
      });

      if (shouldUpdatePlacement) {
        manualPlacementsBefore = updated.assetLocations
          .filter((al) => al.assetKitId == null)
          .sort(
            (a, b) =>
              a.createdAt.getTime() - b.createdAt.getTime() ||
              a.id.localeCompare(b.id)
          )
          .map((al) => ({
            location: { id: al.location.id, name: al.location.name },
            quantity: al.quantity,
          }));
        if (newLocationId) {
          locationChangeQuantity = resolveNewLocationQuantity(
            updated,
            newLocationQuantity
          );
        } else {
          locationChangeQuantity =
            updated.assetLocations.find(
              (al) =>
                al.locationId === currentLocationId && al.assetKitId == null
            )?.quantity ?? null;
        }

        await tx.assetLocation.deleteMany({
          where: { assetId: id, assetKitId: null },
        });
        if (newLocationId) {
          const writtenQuantity = resolveNewLocationQuantity(
            updated,
            newLocationQuantity
          );
          await tx.assetLocation.create({
            data: {
              assetId: id,
              locationId: newLocationId,
              organizationId,
              quantity: writtenQuantity,
            },
          });
          if (newLocationRow) {
            writtenPlacement = {
              location: newLocationRow,
              quantity: writtenQuantity,
            };
          }
        }

        if (custodyBefore) {
          placementRehome = await rehomeCustodyForPlacementChange(tx, {
            assetId: id,
            total: updated.quantity ?? 0,
            before: custodyBefore,
            destinationLocationId: newLocationId ?? null,
          });
        }
      }

      const totalChange =
        quantity != null &&
        lockedAssetType === AssetType.QUANTITY_TRACKED &&
        quantityBeforeUpdate != null
          ? quantity - quantityBeforeUpdate
          : 0;
      await recordStockChanges(tx, {
        organizationId,
        userId,
        changes: [
          {
            assetId: id,
            before: stockBefore,
            events:
              totalChange !== 0
                ? [
                    {
                      category: ConsumptionCategory.ADJUSTMENT,
                      change: totalChange,
                      note: ASSET_EDIT_ADJUSTMENT_NOTE,
                    },
                  ]
                : [],
          },
        ],
      });

      return shouldUpdatePlacement
        ? tx.asset.findUniqueOrThrow({
            where: { id, organizationId },
            include: {
              assetLocations: { include: { location: true } },
              tags: true,
              category: true,
              organization: true,
              assetModel: { select: { id: true, name: true } },
            },
          })
        : updated;
    });

    if (barcodes !== undefined) {
      await updateBarcodes({
        barcodes,
        assetId: id,
        organizationId,
        userId,
      });
    }

    if (preferredBarcodeId !== undefined) {
      const previousPreferred = assetBeforeUpdate?.preferredBarcodeId ?? null;

      const weDeletedPreferredViaCascade =
        previousPreferred !== null &&
        barcodes !== undefined &&
        !barcodes.some(
          (bc) => typeof bc.id === "string" && bc.id === previousPreferred
        );

      const wroteOrAudited = await db.$transaction(async (tx) => {
        const current = await tx.asset.findUniqueOrThrow({
          where: { id, organizationId },
          select: { preferredBarcodeId: true },
        });
        const currentPreferred = current.preferredBarcodeId ?? null;

        const needsWrite = currentPreferred !== targetPreferred;
        if (needsWrite) {
          await tx.asset.update({
            where: { id, organizationId },
            data: { preferredBarcodeId: targetPreferred },
          });
        }

        const auditAttributableToUs =
          needsWrite ||
          (weDeletedPreferredViaCascade &&
            targetPreferred === null &&
            currentPreferred === null);

        if (auditAttributableToUs && previousPreferred !== targetPreferred) {
          await recordEvent(
            {
              organizationId,
              actorUserId: userId,
              action: "ASSET_PREFERRED_BARCODE_CHANGED",
              entityType: "ASSET",
              entityId: id,
              assetId: id,
              field: "preferredBarcodeId",
              fromValue: previousPreferred,
              toValue: targetPreferred,
            },
            tx
          );
          return true;
        }

        return false;
      });

      if (wroteOrAudited) {
        asset.preferredBarcodeId = targetPreferred;
      }
    }

    if (placementRehome) {
      await createCustodyRehomeNote({
        result: placementRehome,
        asset: {
          id,
          type: asset.type,
          unitOfMeasure: asset.unitOfMeasure,
        },
        userId,
        organizationId,
      });
    }

    if (isChangingLocation) {
      try {
        const user = await loadUserForNotes();

        const currentLocation = currentLocationId
          ? await db.location.findFirst({
              where: {
                id: currentLocationId,
                organizationId,
              },
            })
          : null;

        const newLocation = newLocationId
          ? await db.location.findFirst({
              where: {
                id: newLocationId,
                organizationId,
              },
            })
          : null;

        await createLocationChangeNote({
          currentLocation,
          newLocation,
          firstName: user.firstName || "",
          lastName: user.lastName || "",
          displayName: user.displayName,
          assetId: asset.id,
          userId,
          organizationId,
          isRemoving: newLocationId === null,
          type: asset.type,
          unitOfMeasure: asset.unitOfMeasure,
          quantity: locationChangeQuantity,
        });

        await recordEvent({
          organizationId,
          actorUserId: userId,
          action: "ASSET_LOCATION_CHANGED",
          entityType: "ASSET",
          entityId: asset.id,
          assetId: asset.id,
          locationId: newLocation?.id ?? undefined,
          field: "locationId",
          fromValue: currentLocation?.id ?? null,
          toValue: newLocation?.id ?? null,
          meta: assetQtyMeta(asset, locationChangeQuantity),
        });
      } catch (cause) {
        Logger.error(
          new ShelfError({
            cause,
            message: "Failed to record the location change note and event",
            additionalData: {
              assetId: asset.id,
              newLocationId,
              currentLocationId,
            },
            label,
          })
        );
      }
    }

    if (shouldUpdatePlacement) {
      try {
        if (newLocationId && !writtenPlacement) {
          throw new ShelfError({
            cause: null,
            message:
              "A placement was written without its location, so the location activity log was skipped",
            additionalData: { assetId: asset.id, newLocationId },
            label,
          });
        }
        const user = await loadUserForNotes();
        await createAssetLocationMoveNotes({
          moves: placementChangeMoves({
            asset: {
              id: asset.id,
              title: asset.title,
              type: asset.type,
              unitOfMeasure: asset.unitOfMeasure,
            },
            before: manualPlacementsBefore,
            after: writtenPlacement ? [writtenPlacement] : [],
          }),
          actor: { ...user, id: userId },
        });
      } catch (cause) {
        Logger.error(
          cause instanceof ShelfError
            ? cause
            : new ShelfError({
                cause,
                message: "Failed to write the location activity log",
                additionalData: { assetId: asset.id },
                label,
              })
        );
      }
    }

    if (assetBeforeUpdate && trackedFieldUpdates) {
      await Promise.all([
        createAssetNameChangeNote({
          assetId: asset.id,
          organizationId,
          userId,
          previousName: assetBeforeUpdate.title,
          newName: title,
          loadUserForNotes,
        }),
        createAssetDescriptionChangeNote({
          assetId: asset.id,
          organizationId,
          userId,
          previousDescription: assetBeforeUpdate.description,
          newDescription: description,
          loadUserForNotes,
        }),
        createAssetModelChangeNote({
          assetId: asset.id,
          organizationId,
          userId,
          previousModel: assetBeforeUpdate.assetModel,
          newModel: asset.assetModel,
          loadUserForNotes,
        }),
        createAssetCategoryChangeNote({
          assetId: asset.id,
          organizationId,
          userId,
          previousCategory: assetBeforeUpdate.category,
          newCategory: asset.category
            ? {
                id: asset.category.id,
                name: asset.category.name ?? "Unnamed category",
                color: asset.category.color ?? "#575757",
              }
            : null,
          loadUserForNotes,
        }),
        createAssetValuationChangeNote({
          assetId: asset.id,
          organizationId,
          userId,
          previousValuation: assetBeforeUpdate.valuation,
          newValuation: asset.valuation,
          currency: assetBeforeUpdate.organization.currency,
          locale: getLocale(request),
          loadUserForNotes,
        }),
        createAssetQuantityChangeNote({
          assetId: asset.id,
          organizationId,
          userId,
          previousQuantity: assetBeforeUpdate.quantity,
          newQuantity: quantity,
          previousMinQuantity: assetBeforeUpdate.minQuantity,
          newMinQuantity: minQuantity,
          previousConsumptionType: assetBeforeUpdate.consumptionType,
          newConsumptionType: consumptionType,
          previousUnitOfMeasure: assetBeforeUpdate.unitOfMeasure,
          newUnitOfMeasure: unitOfMeasure,
          loadUserForNotes,
        }),
      ]);

      const fieldChangeEvents: Parameters<typeof recordEvents>[0] = [];
      if (
        typeof title !== "undefined" &&
        assetBeforeUpdate.title !== asset.title
      ) {
        fieldChangeEvents.push({
          organizationId,
          actorUserId: userId,
          action: "ASSET_NAME_CHANGED",
          entityType: "ASSET",
          entityId: asset.id,
          assetId: asset.id,
          field: "title",
          fromValue: assetBeforeUpdate.title ?? null,
          toValue: asset.title ?? null,
        });
      }
      if (
        typeof description !== "undefined" &&
        (assetBeforeUpdate.description ?? null) !== (asset.description ?? null)
      ) {
        fieldChangeEvents.push({
          organizationId,
          actorUserId: userId,
          action: "ASSET_DESCRIPTION_CHANGED",
          entityType: "ASSET",
          entityId: asset.id,
          assetId: asset.id,
          field: "description",
          fromValue: assetBeforeUpdate.description ?? null,
          toValue: asset.description ?? null,
        });
      }
      if (
        typeof categoryId !== "undefined" &&
        (assetBeforeUpdate.category?.id ?? null) !==
          (asset.category?.id ?? null)
      ) {
        fieldChangeEvents.push({
          organizationId,
          actorUserId: userId,
          action: "ASSET_CATEGORY_CHANGED",
          entityType: "ASSET",
          entityId: asset.id,
          assetId: asset.id,
          field: "categoryId",
          fromValue: assetBeforeUpdate.category?.id ?? null,
          toValue: asset.category?.id ?? null,
        });
      }
      if (
        typeof assetModelId !== "undefined" &&
        (assetBeforeUpdate.assetModel?.id ?? null) !==
          (asset.assetModelId ?? null)
      ) {
        fieldChangeEvents.push({
          organizationId,
          actorUserId: userId,
          action: "ASSET_MODEL_CHANGED",
          entityType: "ASSET",
          entityId: asset.id,
          assetId: asset.id,
          field: "assetModelId",
          fromValue: assetBeforeUpdate.assetModel?.id ?? null,
          toValue: asset.assetModelId ?? null,
        });
      }
      if (
        typeof valuation !== "undefined" &&
        (assetBeforeUpdate.valuation ?? null) !== (asset.valuation ?? null)
      ) {
        fieldChangeEvents.push({
          organizationId,
          actorUserId: userId,
          action: "ASSET_VALUATION_CHANGED",
          entityType: "ASSET",
          entityId: asset.id,
          assetId: asset.id,
          field: "valuation",
          fromValue: assetBeforeUpdate.valuation ?? null,
          toValue: asset.valuation ?? null,
        });
      }
      if (
        typeof quantity !== "undefined" &&
        (assetBeforeUpdate.quantity ?? null) !== (asset.quantity ?? null)
      ) {
        fieldChangeEvents.push({
          organizationId,
          actorUserId: userId,
          action: "ASSET_QUANTITY_CHANGED",
          entityType: "ASSET",
          entityId: asset.id,
          assetId: asset.id,
          field: "quantity",
          fromValue: assetBeforeUpdate.quantity ?? null,
          toValue: asset.quantity ?? null,
        });
      }
      if (
        typeof minQuantity !== "undefined" &&
        (assetBeforeUpdate.minQuantity ?? null) !== (asset.minQuantity ?? null)
      ) {
        fieldChangeEvents.push({
          organizationId,
          actorUserId: userId,
          action: "ASSET_MIN_QUANTITY_CHANGED",
          entityType: "ASSET",
          entityId: asset.id,
          assetId: asset.id,
          field: "minQuantity",
          fromValue: assetBeforeUpdate.minQuantity ?? null,
          toValue: asset.minQuantity ?? null,
        });
      }
      if (fieldChangeEvents.length > 0) {
        await recordEvents(fieldChangeEvents);
      }
    }

    if (isTagUpdate) {
      await createTagChangeNoteIfNeeded({
        assetId: asset.id,
        organizationId,
        userId,
        previousTags,
        currentTags: asset.tags ?? [],
        loadUserForNotes,
      });

      const previousTagIds = new Set(previousTags.map((t) => t.id));
      const currentTagIds = new Set((asset.tags ?? []).map((t) => t.id));
      const setsDiffer =
        previousTagIds.size !== currentTagIds.size ||
        [...previousTagIds].some((t) => !currentTagIds.has(t));
      if (setsDiffer) {
        await recordEvent({
          organizationId,
          actorUserId: userId,
          action: "ASSET_TAGS_CHANGED",
          entityType: "ASSET",
          entityId: asset.id,
          assetId: asset.id,
          field: "tags",
          fromValue: [...previousTagIds],
          toValue: [...currentTagIds],
        });
      }
    }

    if (customFieldsValuesFromForm && customFieldsValuesFromForm.length > 0) {
      const potentialChanges = detectPotentialChanges(
        currentCustomFieldsValuesWithFields,
        customFieldsValuesFromForm
      );

      if (potentialChanges.length > 0) {
        const [user, customFieldsFromForm] = await Promise.all([
          db.user.findFirst({
            where: { id: userId },
            select: { firstName: true, lastName: true, displayName: true },
          }),
          db.customField.findMany({
            where: {
              id: { in: customFieldsValuesFromForm.map((cf) => cf.id) },
              organizationId,
              active: true,
              deletedAt: null,
            },
            select: { id: true, name: true, type: true },
          }),
        ]);

        const changes = detectCustomFieldChanges(
          currentCustomFieldsValuesWithFields,
          customFieldsValuesFromForm,
          customFieldsFromForm
        );

        if (changes.length > 0) {
          const notePromises = changes.map((change: CustomFieldChangeInfo) =>
            createCustomFieldChangeNote({
              customFieldName: change.customFieldName,
              previousValue: change.previousValue,
              newValue: change.newValue,
              firstName: user?.firstName || "",
              lastName: user?.lastName || "",
              displayName: user?.displayName,
              assetId: asset.id,
              userId,
              organizationId,
              isFirstTimeSet: change.isFirstTimeSet,
            })
          );

          await Promise.all(notePromises);

          await recordEvents(
            changes.map((change: CustomFieldChangeInfo) => ({
              organizationId,
              actorUserId: userId,
              action: "ASSET_CUSTOM_FIELD_CHANGED",
              entityType: "ASSET",
              entityId: asset.id,
              assetId: asset.id,
              field: change.customFieldName,
              fromValue: (change.previousValue ?? null) as any,
              toValue: (change.newValue ?? null) as any,
              meta: { isFirstTimeSet: change.isFirstTimeSet },
            }))
          );
        }
      }
    }

    const isQuantityTrackedAsset =
      lockedAssetType === AssetType.QUANTITY_TRACKED ||
      asset.type === AssetType.QUANTITY_TRACKED;
    const quantityChanged =
      quantity != null &&
      quantityBeforeUpdate != null &&
      quantity !== quantityBeforeUpdate;
    const minQuantityChanged =
      typeof minQuantity !== "undefined" &&
      (assetBeforeUpdate?.minQuantity ?? null) !== (asset.minQuantity ?? null);
    if (isQuantityTrackedAsset && (quantityChanged || minQuantityChanged)) {
      try {
        await checkAndNotifyLowStock({ assetId: id, userId, organizationId });
      } catch (lowStockError) {
        Logger.error(
          new ShelfError({
            cause: lowStockError,
            message:
              "Failed to run low-stock check after asset quantity/threshold edit",
            label: "Assets",
            additionalData: { assetId: id, organizationId },
          })
        );
      }
    }

    return asset;
  } catch (cause) {
    throwIfAssetQuantityOverAllocation(cause, {
      label: "Assets",
      additionalData: { userId, id, organizationId },
    });

    if (isLikeShelfError(cause)) {
      throw cause;
    }

    const archivedMidWrite = await archivedMidWriteError(
      cause,
      { id, organizationId },
      { userId, id, organizationId }
    );
    if (archivedMidWrite) {
      throw archivedMidWrite;
    }

    throw maybeUniqueConstraintViolation(cause, "Asset", {
      additionalData: { userId, id, organizationId },
    });
  }
}

export async function assertAssetDeleteConfirmed({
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
      assetDb
        .findFirst({
          where: { id, organizationId },
          select: { title: true },
        })
        .then((asset) => asset?.title ?? null),
    label,
  });
}

async function archivedMidWriteError(
  cause: unknown,
  asset: { id: string; organizationId: string },
  additionalData: AdditionalData
): Promise<ShelfError | null> {
  if (!isNotFoundError(cause)) {
    return null;
  }

  const current = await assetDb.findFirst({
    where: { id: asset.id, organizationId: asset.organizationId },
    select: { archivedAt: true },
  });
  if (!current?.archivedAt) {
    return null;
  }

  return new ShelfError({
    cause: null,
    title: "设备已归档",
    message:
      "This asset was archived while you were editing it. Reinstate it to make changes.",
    additionalData,
    label: "Assets",
    status: 400,
    shouldBeCaptured: false,
  });
}

export async function deleteAsset({
  id,
  organizationId,
  actorUserId,
}: Pick<Asset, "id"> & {
  organizationId: Organization["id"];
  actorUserId?: string;
}) {
  try {
    const deletedAsset = await db.$transaction(async (tx) => {
      const deleted = await tx.asset.delete({
        where: { id, organizationId },
        select: {
          reminders: {
            select: {
              alertDateTime: true,
              activeSchedulerReference: true,
              recurrenceUnit: true,
              recurrenceInterval: true,
            },
          },
        },
      });

      await recordEvent(
        {
          organizationId,
          actorUserId: actorUserId ?? null,
          action: "ASSET_DELETED",
          entityType: "ASSET",
          entityId: id,
          assetId: id,
        },
        tx
      );

      return deleted;
    });

    void removeImageFilesOfDeletedAssets({ assetIds: [id], organizationId });

    await Promise.all(deletedAsset.reminders.map(cancelAssetReminderScheduler));
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: "Something went wrong while deleting asset",
      additionalData: { id, organizationId },
      label,
    });
  }
}

async function resolveArchiveActorLink(actorUserId?: string): Promise<string> {
  if (!actorUserId) return "**System**";
  const actor = await getUserByID(actorUserId, {
    select: { id: true, ...USER_NAME_SELECT } satisfies Prisma.UserSelect,
  });
  return wrapUserLinkForNote({ ...actor, id: actor.id });
}

async function writeArchiveStateNotes(
  tx: {
    note: {
      createMany: (args: {
        data: Prisma.NoteUncheckedCreateInput[];
      }) => Promise<{ count: number }>;
    };
  },
  {
    assetIds,
    actorUserId,
    actorLink,
    verb,
  }: {
    assetIds: string[];
    actorUserId?: string;
    actorLink: string;
    verb: "archived" | "reinstated";
  }
): Promise<void> {
  if (assetIds.length === 0) return;

  await tx.note.createMany({
    data: assetIds.map((assetId) => ({
      content: `${actorLink} ${verb} the asset.`,
      type: "UPDATE" as const,
      userId: actorUserId ?? null,
      assetId,
    })),
  });
}

async function findDraftBookingsHoldingAssets(
  tx: { booking: Pick<typeof db.booking, "findMany"> },
  {
    assetIds,
    organizationId,
  }: {
    assetIds: string[];
    organizationId: string;
  }
): Promise<Array<{ id: string; name: string }>> {
  if (assetIds.length === 0) return [];
  return tx.booking.findMany({
    where: {
      organizationId,
      status: BookingStatus.DRAFT,
      bookingAssets: { some: { assetId: { in: assetIds } } },
    },
    select: { id: true, name: true },
    orderBy: { createdAt: "asc" },
  });
}

const ARCHIVE_BLOCKING_BOOKING_STATUSES: BookingStatus[] = [
  BookingStatus.RESERVED,
  BookingStatus.ONGOING,
  BookingStatus.OVERDUE,
];

async function assertNoModelShortfallUnlessConfirmed({
  assetModelIds,
  organizationId,
  confirmed,
  tx,
}: {
  assetModelIds: string[];
  organizationId: string;
  confirmed: boolean;
  tx: Parameters<typeof findModelReservationsShortAfterArchive>[0]["tx"];
}): Promise<ModelReservationShortfall[]> {
  if (assetModelIds.length === 0) return [];

  const shortfalls = await findModelReservationsShortAfterArchive({
    assetModelIds,
    organizationId,
    tx,
  });
  if (shortfalls.length === 0 || confirmed) return shortfalls;

  throw new ShelfError({
    cause: null,
    title: "Model reservations affected",
    message: formatModelShortfallMessage(shortfalls),
    additionalData: { organizationId, shortfalls },
    label,
    status: 409,
    shouldBeCaptured: false,
  });
}

async function noteModelShortfallsOnBookings(
  tx: Parameters<typeof createSystemBookingNotes>[1],
  {
    shortfalls,
    archivedTitles,
    actorLink,
    organizationId,
  }: {
    shortfalls: ModelReservationShortfall[];
    archivedTitles: string[];
    actorLink: string;
    organizationId: string;
  }
): Promise<void> {
  if (shortfalls.length === 0) return;

  const what =
    archivedTitles.length === 1
      ? wrapNameForNote(archivedTitles[0])
      : `${archivedTitles.length} assets`;

  await createSystemBookingNotes(
    {
      notes: shortfalls.map((shortfall) => ({
        bookingId: shortfall.bookingId,
        content: `${actorLink} archived ${what}. This booking's reservation of ${wrapNameForNote(
          shortfall.modelName
        )} is now ${shortfall.short} ${
          shortfall.short === 1 ? "unit" : "units"
        } short for its dates. Reduce it to what can be assigned.`,
      })),
      organizationId,
    },
    tx
  );
}

export async function archiveAsset({
  id,
  organizationId,
  actorUserId,
  confirmModelShortfall = false,
}: Pick<Asset, "id"> & {
  organizationId: Organization["id"];
  actorUserId?: string;
  confirmModelShortfall?: boolean;
}) {
  try {
    const asset = await assetDb.findFirst({
      where: { id, organizationId },
      select: {
        id: true,
        title: true,
        type: true,
        status: true,
        archivedAt: true,
        assetModelId: true,
      },
    });

    if (!asset) {
      throw new ShelfError({
        cause: null,
        title: "Asset not found",
        message:
          "This asset does not exist or does not belong to your workspace.",
        status: 404,
        label,
        shouldBeCaptured: false,
      });
    }

    if (asset.archivedAt) {
      throw new ShelfError({
        cause: null,
        title: "Already archived",
        message: "This asset is already archived.",
        status: 409,
        label,
        shouldBeCaptured: false,
      });
    }

    if (asset.type !== AssetType.INDIVIDUAL) {
      throw new ShelfError({
        cause: null,
        title: "Can't archive this asset",
        message:
          "Only individual assets can be archived. Quantity-tracked assets aren't supported yet.",
        status: 400,
        label,
        shouldBeCaptured: false,
      });
    }

    if (asset.status !== AssetStatus.AVAILABLE) {
      throw new ShelfError({
        cause: null,
        title: "Can't archive this asset",
        message:
          "Assets that are checked out or in custody can't be archived. Check the asset back in first, then archive it.",
        status: 400,
        label,
        shouldBeCaptured: false,
      });
    }

    const activeBookingCount = await db.bookingAsset.count({
      where: {
        assetId: id,
        booking: { status: { in: ARCHIVE_BLOCKING_BOOKING_STATUSES } },
      },
    });

    if (activeBookingCount > 0) {
      throw new ShelfError({
        cause: null,
        title: "Can't archive this asset",
        message:
          "This asset is in a reserved or checked-out booking. Remove it from that booking, then archive it.",
        status: 400,
        label,
        shouldBeCaptured: false,
      });
    }

    const archivedAt = new Date();
    const actorLink = await resolveArchiveActorLink(actorUserId);

    const draftBookings = await db.$transaction(async (tx) => {
      await lockAssetsForArchiveGuard(tx, [id], organizationId);

      const { count } = await tx.asset.updateMany({
        where: {
          id,
          organizationId,
          type: AssetType.INDIVIDUAL,
          status: AssetStatus.AVAILABLE,
          archivedAt: null,
          bookingAssets: {
            none: {
              booking: { status: { in: ARCHIVE_BLOCKING_BOOKING_STATUSES } },
            },
          },
        },
        data: { archivedAt },
      });

      if (count === 0) {
        throw new ShelfError({
          cause: null,
          title: "Can't archive this asset",
          message:
            "The asset's status changed before it could be archived. Please refresh and try again.",
          status: 409,
          label,
          shouldBeCaptured: false,
        });
      }

      const shortfalls = await assertNoModelShortfallUnlessConfirmed({
        assetModelIds: asset.assetModelId ? [asset.assetModelId] : [],
        organizationId,
        confirmed: confirmModelShortfall,
        tx,
      });
      await noteModelShortfallsOnBookings(tx, {
        shortfalls,
        archivedTitles: [asset.title],
        actorLink,
        organizationId,
      });

      await recordEvent(
        {
          organizationId,
          actorUserId: actorUserId ?? null,
          action: "ASSET_ARCHIVED",
          entityType: "ASSET",
          entityId: id,
          assetId: id,
        },
        tx
      );

      await writeArchiveStateNotes(tx, {
        assetIds: [id],
        actorUserId,
        actorLink,
        verb: "archived",
      });

      return findDraftBookingsHoldingAssets(tx, {
        assetIds: [id],
        organizationId,
      });
    });

    return { id, archivedAt, draftBookings };
  } catch (cause) {
    if (isLikeShelfError(cause)) {
      throw cause;
    }
    throw new ShelfError({
      cause,
      message: "Something went wrong while archiving the asset.",
      additionalData: { id, organizationId },
      label,
    });
  }
}

const NOT_IN_AN_IN_USE_KIT = {
  assetKits: { none: { kit: { status: { not: KitStatus.AVAILABLE } } } },
} satisfies Prisma.AssetWhereInput;

export async function unarchiveAsset({
  id,
  organizationId,
  actorUserId,
}: Pick<Asset, "id"> & {
  organizationId: Organization["id"];
  actorUserId?: string;
}) {
  try {
    const asset = await assetDb.findFirst({
      where: { id, organizationId },
      select: {
        id: true,
        archivedAt: true,
        availableToBook: true,
        assetKits: { select: { kit: { select: { status: true } } } },
      },
    });

    if (!asset) {
      throw new ShelfError({
        cause: null,
        title: "Asset not found",
        message:
          "This asset does not exist or does not belong to your workspace.",
        status: 404,
        label,
        shouldBeCaptured: false,
      });
    }

    if (!asset.archivedAt) {
      throw new ShelfError({
        cause: null,
        title: "Not archived",
        message: "This asset is not archived.",
        status: 409,
        label,
        shouldBeCaptured: false,
      });
    }

    if (asset.assetKits.some((ak) => ak.kit.status !== KitStatus.AVAILABLE)) {
      throw new ShelfError({
        cause: null,
        title: "Kit in use",
        message: KIT_IN_USE_REINSTATE_REASON,
        status: 400,
        label,
        shouldBeCaptured: false,
      });
    }

    const actorLink = await resolveArchiveActorLink(actorUserId);

    await db.$transaction(async (tx) => {
      const { count } = await tx.asset.updateMany({
        where: {
          id,
          organizationId,
          archivedAt: { not: null },
          ...NOT_IN_AN_IN_USE_KIT,
        },
        data: { archivedAt: null },
      });

      if (count === 0) {
        throw new ShelfError({
          cause: null,
          title: "Not reinstated",
          message:
            "This asset could not be reinstated: it is no longer archived, or its kit went into custody or out on a booking. Refresh and try again.",
          status: 409,
          label,
          shouldBeCaptured: false,
        });
      }

      await recordEvent(
        {
          organizationId,
          actorUserId: actorUserId ?? null,
          action: "ASSET_UNARCHIVED",
          entityType: "ASSET",
          entityId: id,
          assetId: id,
        },
        tx
      );

      await writeArchiveStateNotes(tx, {
        assetIds: [id],
        actorUserId,
        actorLink,
        verb: "reinstated",
      });
    });

    return { id, availableToBook: asset.availableToBook };
  } catch (cause) {
    if (isLikeShelfError(cause)) {
      throw cause;
    }
    throw new ShelfError({
      cause,
      message: "Something went wrong while reinstating the asset.",
      additionalData: { id, organizationId },
      label,
    });
  }
}

export async function bulkArchiveAssets({
  organizationId,
  assetIds,
  currentSearchParams,
  settings,
  lastAuditDateAccess,
  bookableScope,
  actorUserId,
  timeZone = "UTC",
  confirmModelShortfall = false,
}: {
  organizationId: Asset["organizationId"];
  assetIds: Asset["id"][];
  currentSearchParams?: string | null;
  settings: AssetIndexSettings;
  lastAuditDateAccess: LastAuditDateAccess;
  bookableScope: BookableListScope | null;
  actorUserId?: string;
  timeZone?: string;
  confirmModelShortfall?: boolean;
}): Promise<{
  archivedCount: number;
  skippedCount: number;
  draftBookings: Array<{ id: string; name: string }>;
}> {
  try {
    const resolvedIds = await resolveAssetIdsForBulkOperation({
      assetIds,
      organizationId,
      currentSearchParams,
      settings,
      allowedTeamMemberIds: "all",
      custodySearchScope: "all",
      timeZone,
      honorArchivedView: true,
      lastAuditDateAccess,
      bookableScope,
    });

    const eligible = await assetDb.findMany({
      where: {
        id: { in: resolvedIds },
        organizationId,
        type: AssetType.INDIVIDUAL,
        status: AssetStatus.AVAILABLE,
        archivedAt: null,
        bookingAssets: {
          none: {
            booking: { status: { in: ARCHIVE_BLOCKING_BOOKING_STATUSES } },
          },
        },
      },
      select: { id: true },
    });
    const eligibleIds = eligible.map((a) => a.id);

    if (eligibleIds.length === 0) {
      return {
        archivedCount: 0,
        skippedCount: resolvedIds.length,
        draftBookings: [],
      };
    }

    const archivedAt = new Date();

    let archivedIds: string[] = [];
    const actorLink = await resolveArchiveActorLink(actorUserId);

    const draftBookings = await db.$transaction(async (tx) => {
      await lockAssetsForArchiveGuard(tx, eligibleIds, organizationId);

      await tx.asset.updateMany({
        where: {
          id: { in: eligibleIds },
          organizationId,
          type: AssetType.INDIVIDUAL,
          status: AssetStatus.AVAILABLE,
          archivedAt: null,
          bookingAssets: {
            none: {
              booking: { status: { in: ARCHIVE_BLOCKING_BOOKING_STATUSES } },
            },
          },
        },
        data: { archivedAt },
      });

      const written = await tx.asset.findMany({
        where: { id: { in: eligibleIds }, organizationId, archivedAt },
        select: { id: true, title: true, assetModelId: true },
      });
      archivedIds = written.map((a) => a.id);

      if (archivedIds.length === 0) return [];

      const shortfalls = await assertNoModelShortfallUnlessConfirmed({
        assetModelIds: written.flatMap((a) =>
          a.assetModelId ? [a.assetModelId] : []
        ),
        organizationId,
        confirmed: confirmModelShortfall,
        tx,
      });
      await noteModelShortfallsOnBookings(tx, {
        shortfalls,
        archivedTitles: written.map((a) => a.title),
        actorLink,
        organizationId,
      });

      await recordEvents(
        archivedIds.map((assetId) => ({
          organizationId,
          actorUserId: actorUserId ?? null,
          action: "ASSET_ARCHIVED" as const,
          entityType: "ASSET" as const,
          entityId: assetId,
          assetId,
        })),
        tx
      );

      await writeArchiveStateNotes(tx, {
        assetIds: archivedIds,
        actorUserId,
        actorLink,
        verb: "archived",
      });

      return findDraftBookingsHoldingAssets(tx, {
        assetIds: archivedIds,
        organizationId,
      });
    });

    return {
      archivedCount: archivedIds.length,
      skippedCount: resolvedIds.length - archivedIds.length,
      draftBookings,
    };
  } catch (cause) {
    if (isLikeShelfError(cause)) {
      throw cause;
    }
    throw new ShelfError({
      cause,
      message: "Something went wrong while archiving the selected assets.",
      additionalData: { organizationId },
      label,
    });
  }
}

export async function bulkUnarchiveAssets({
  organizationId,
  assetIds,
  currentSearchParams,
  settings,
  lastAuditDateAccess,
  bookableScope,
  actorUserId,
  timeZone = "UTC",
}: {
  organizationId: Asset["organizationId"];
  assetIds: Asset["id"][];
  currentSearchParams?: string | null;
  settings: AssetIndexSettings;
  lastAuditDateAccess: LastAuditDateAccess;
  bookableScope: BookableListScope | null;
  actorUserId?: string;
  timeZone?: string;
}): Promise<{ unarchivedCount: number; skippedCount: number }> {
  try {
    const resolvedIds = await resolveAssetIdsForBulkOperation({
      assetIds,
      organizationId,
      currentSearchParams,
      settings,
      allowedTeamMemberIds: "all",
      custodySearchScope: "all",
      timeZone,
      honorArchivedView: true,
      lastAuditDateAccess,
      bookableScope,
    });

    const eligible = await assetDb.findMany({
      where: {
        id: { in: resolvedIds },
        organizationId,
        archivedAt: { not: null },
        ...NOT_IN_AN_IN_USE_KIT,
      },
      select: { id: true },
    });
    const eligibleIds = eligible.map((a) => a.id);

    if (eligibleIds.length === 0) {
      return { unarchivedCount: 0, skippedCount: resolvedIds.length };
    }

    let unarchivedIds: string[] = [];
    const actorLink = await resolveArchiveActorLink(actorUserId);

    await db.$transaction(async (tx) => {
      await lockAssetsForArchiveGuard(tx, eligibleIds, organizationId);

      const stillArchived = await tx.asset.findMany({
        where: {
          id: { in: eligibleIds },
          organizationId,
          archivedAt: { not: null },
          ...NOT_IN_AN_IN_USE_KIT,
        },
        select: { id: true },
      });
      unarchivedIds = stillArchived.map((a) => a.id);

      if (unarchivedIds.length === 0) return;

      await tx.asset.updateMany({
        where: {
          id: { in: unarchivedIds },
          organizationId,
          archivedAt: { not: null },
          ...NOT_IN_AN_IN_USE_KIT,
        },
        data: { archivedAt: null },
      });

      await recordEvents(
        unarchivedIds.map((assetId) => ({
          organizationId,
          actorUserId: actorUserId ?? null,
          action: "ASSET_UNARCHIVED" as const,
          entityType: "ASSET" as const,
          entityId: assetId,
          assetId,
        })),
        tx
      );

      await writeArchiveStateNotes(tx, {
        assetIds: unarchivedIds,
        actorUserId,
        actorLink,
        verb: "reinstated",
      });
    });

    return {
      unarchivedCount: unarchivedIds.length,
      skippedCount: resolvedIds.length - unarchivedIds.length,
    };
  } catch (cause) {
    if (isLikeShelfError(cause)) {
      throw cause;
    }
    throw new ShelfError({
      cause,
      message: "Something went wrong while reinstating the selected assets.",
      additionalData: { organizationId },
      label,
    });
  }
}

export async function replaceAssetPlacements({
  assetId,
  organizationId,
  userId,
  placements,
}: {
  assetId: string;
  organizationId: Asset["organizationId"];
  userId: User["id"];
  placements: Array<{ locationId: string; quantity: number }>;
}) {
  try {
    await assertAssetsAreNotArchived({
      assetIds: [assetId],
      organizationId,
      actorUserId: userId,
    });

    const asset = await assetDb.findUniqueOrThrow({
      where: { id: assetId, organizationId },
      select: {
        id: true,
        title: true,
        type: true,
        quantity: true,
        unitOfMeasure: true,
      },
    });

    const seenLocationIds = new Set<string>();
    for (const p of placements) {
      if (!p.locationId || typeof p.locationId !== "string") {
        throw new ShelfError({
          cause: null,
          message: "Each placement must reference a location.",
          status: 400,
          label: "Assets",
          additionalData: { assetId, placements },
          shouldBeCaptured: false,
        });
      }
      if (!Number.isInteger(p.quantity) || p.quantity < 1) {
        throw new ShelfError({
          cause: null,
          message: `Each placement quantity must be a positive integer (got ${p.quantity} for ${p.locationId}).`,
          status: 400,
          label: "Assets",
          additionalData: { assetId, placements },
          shouldBeCaptured: false,
        });
      }
      if (seenLocationIds.has(p.locationId)) {
        throw new ShelfError({
          cause: null,
          message:
            "Duplicate location in the submitted placements — each location can appear at most once per asset.",
          status: 400,
          label: "Assets",
          additionalData: { assetId, placements },
          shouldBeCaptured: false,
        });
      }
      seenLocationIds.add(p.locationId);
    }

    if (asset.type !== AssetType.QUANTITY_TRACKED) {
      if (placements.length > 1) {
        throw new ShelfError({
          cause: null,
          message:
            "INDIVIDUAL assets can only be placed at one location. Remove the extra rows or change the asset type.",
          status: 400,
          label: "Assets",
          additionalData: { assetId },
          shouldBeCaptured: false,
        });
      }
      placements = placements.map((p) => ({ ...p, quantity: 1 }));
    }

    if (asset.type === AssetType.QUANTITY_TRACKED) {
      const total = asset.quantity ?? 0;
      const submittedSum = placements.reduce((s, p) => s + p.quantity, 0);
      if (submittedSum > total) {
        throw new ShelfError({
          cause: null,
          title: "Quantity exceeds available pool",
          message: `Submitted placements sum to ${submittedSum} but the asset has only ${total} units total.`,
          status: 400,
          label: "Assets",
          additionalData: {
            assetId,
            submittedSum,
            total,
          },
          shouldBeCaptured: false,
        });
      }
    }

    const submittedLocations = new Map<string, { id: string; name: string }>();
    if (placements.length > 0) {
      const orgLocations = await db.location.findMany({
        where: {
          id: { in: placements.map((p) => p.locationId) },
          organizationId,
        },
        select: { id: true, name: true },
      });
      if (orgLocations.length !== placements.length) {
        throw new ShelfError({
          cause: null,
          message: "One or more locations don't belong to your organization.",
          status: 403,
          label: "Assets",
          additionalData: { assetId, organizationId },
          shouldBeCaptured: true,
        });
      }
      for (const l of orgLocations) submittedLocations.set(l.id, l);
    }

    type ManualRow = {
      locationId: string;
      quantity: number;
      location: { id: string; name: string };
    };
    let toCreate: Array<{ locationId: string; quantity: number }> = [];
    let toUpdate: Array<{ locationId: string; quantity: number }> = [];
    let toDelete: ManualRow[] = [];
    let manualByLocation = new Map<string, ManualRow>();
    let rehome: Awaited<
      ReturnType<typeof rehomeCustodyForPlacementChange>
    > | null = null;

    await db.$transaction(async (tx) => {
      const locked = await lockAssetForQuantityUpdate(
        tx,
        assetId,
        organizationId
      );

      if (locked.type === AssetType.QUANTITY_TRACKED) {
        const lockedTotal = locked.quantity ?? 0;
        const submittedSum = placements.reduce((s, p) => s + p.quantity, 0);
        if (submittedSum > lockedTotal) {
          throw new ShelfError({
            cause: null,
            title: "Quantity exceeds available pool",
            message: `The asset's total changed to ${lockedTotal} while you were editing. Submitted placements sum to ${submittedSum}. Reopen the dialog to see the current numbers.`,
            status: 409,
            label: "Assets",
            additionalData: {
              assetId,
              submittedSum,
              lockedTotal,
            },
            shouldBeCaptured: false,
          });
        }
      }

      const lockedManual = await tx.assetLocation.findMany({
        where: { assetId, assetKitId: null },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          locationId: true,
          quantity: true,
          location: { select: { id: true, name: true } },
        },
      });

      const stockBefore =
        locked.type === AssetType.QUANTITY_TRACKED
          ? await readStockState(tx, { assetId, organizationId })
          : null;

      const custodyBefore =
        locked.type === AssetType.QUANTITY_TRACKED
          ? await loadCustodySources(tx, {
              assetId,
              total: locked.quantity ?? 0,
            })
          : null;

      const currentByLocation = new Map(
        lockedManual.map((al) => [al.locationId, al])
      );
      manualByLocation = currentByLocation;
      const submittedByLocation = new Map(
        placements.map((p) => [p.locationId, p])
      );

      toCreate = placements.filter((p) => !currentByLocation.has(p.locationId));
      toDelete = lockedManual.filter(
        (al) => !submittedByLocation.has(al.locationId)
      );
      toUpdate = placements.filter((p) => {
        const existing = currentByLocation.get(p.locationId);
        return existing != null && existing.quantity !== p.quantity;
      });

      if (toDelete.length > 0) {
        await tx.assetLocation.deleteMany({
          where: {
            assetId,
            assetKitId: null,
            locationId: { in: toDelete.map((al) => al.locationId) },
          },
        });
      }
      for (const u of toUpdate) {
        await tx.assetLocation.updateMany({
          where: { assetId, locationId: u.locationId, assetKitId: null },
          data: { quantity: u.quantity },
        });
      }
      if (toCreate.length > 0) {
        await tx.assetLocation.createMany({
          data: toCreate.map((p) => ({
            assetId,
            locationId: p.locationId,
            organizationId,
            quantity: p.quantity,
          })),
        });
      }

      await recordStockChanges(tx, {
        organizationId,
        userId,
        changes: [{ assetId, before: stockBefore }],
      });

      const events: Parameters<typeof recordEvents>[0] = [
        ...toCreate.map((p) => ({
          organizationId,
          actorUserId: userId,
          action: "ASSET_LOCATION_CHANGED" as const,
          entityType: "ASSET" as const,
          entityId: assetId,
          assetId,
          locationId: p.locationId,
          field: "locationId",
          fromValue: null,
          toValue: p.locationId,
          meta: assetQtyMeta(asset, p.quantity),
        })),
        ...toDelete.map((al) => ({
          organizationId,
          actorUserId: userId,
          action: "ASSET_LOCATION_CHANGED" as const,
          entityType: "ASSET" as const,
          entityId: assetId,
          assetId,
          field: "locationId",
          fromValue: al.locationId,
          toValue: null,
          meta: assetQtyMeta(asset, al.quantity),
        })),
      ];
      if (events.length > 0) {
        await recordEvents(events, tx);
      }

      if (custodyBefore) {
        rehome = await rehomeCustodyForPlacementChange(tx, {
          assetId,
          total: locked.quantity ?? 0,
          before: custodyBefore,
        });
      }
    });

    if (rehome) {
      await createCustodyRehomeNote({
        result: rehome,
        asset: {
          id: assetId,
          type: asset.type,
          unitOfMeasure: asset.unitOfMeasure,
        },
        userId,
        organizationId,
      });
    }

    if (toCreate.length > 0 || toDelete.length > 0 || toUpdate.length > 0) {
      const user = await getUserByID(userId, {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          displayName: true,
        } satisfies Prisma.UserSelect,
      });
      const firstName = user?.firstName ?? "";
      const lastName = user?.lastName ?? "";

      const qtyChangeNoteCalls = toUpdate.flatMap((p) => {
        const existing = manualByLocation.get(p.locationId);
        const locationMeta = submittedLocations.get(p.locationId);
        if (!existing || !locationMeta) return [];
        const fromCount = formatUnitCount(asset, existing.quantity);
        const toCount = formatUnitCount(asset, p.quantity);
        if (!fromCount || !toCount) return [];
        const actor = wrapUserLinkForNote({ ...user, id: userId });
        const locationLink = wrapLinkForNote(
          `/locations/${locationMeta.id}`,
          locationMeta.name.trim()
        );
        return [
          createNote({
            content: `${actor} changed quantity at ${locationLink} from ${fromCount} to ${toCount}.`,
            type: "UPDATE",
            userId,
            assetId,
            organizationId,
          }),
        ];
      });

      await Promise.all([
        ...toCreate.map((p) => {
          const location = submittedLocations.get(p.locationId);
          if (!location) return Promise.resolve();
          return createLocationChangeNote({
            currentLocation: null,
            newLocation: location,
            firstName,
            lastName,
            displayName: user?.displayName ?? null,
            assetId,
            userId,
            isRemoving: false,
            organizationId,
            type: asset.type,
            unitOfMeasure: asset.unitOfMeasure,
            quantity: p.quantity,
          });
        }),
        ...toDelete.map((al) =>
          createLocationChangeNote({
            currentLocation: al.location,
            newLocation: null,
            firstName,
            lastName,
            displayName: user?.displayName ?? null,
            assetId,
            userId,
            isRemoving: true,
            organizationId,
            type: asset.type,
            unitOfMeasure: asset.unitOfMeasure,
            quantity: al.quantity,
          })
        ),
        ...qtyChangeNoteCalls,
        createAssetLocationMoveNotes({
          moves: placementChangeMoves({
            asset,
            before: [...manualByLocation.values()],
            after: placements.flatMap((p) => {
              const location = submittedLocations.get(p.locationId);
              return location ? [{ location, quantity: p.quantity }] : [];
            }),
          }),
          actor: { ...user, id: userId },
        }),
      ]);
    }

    return { ok: true as const };
  } catch (cause) {
    throwIfAssetQuantityOverAllocation(cause, {
      label: "Assets",
      additionalData: { assetId, userId, organizationId },
    });

    if (isLikeShelfError(cause)) throw cause;
    throw new ShelfError({
      cause,
      message: "Something went wrong while updating asset placements.",
      additionalData: { assetId, userId, organizationId },
      label: "Assets",
    });
  }
}

export async function updateAssetMainImage({
  request,
  assetId,
  userId,
  organizationId,
  isNewAsset = false,
}: {
  request: Request;
  assetId: string;
  userId: User["id"];
  organizationId: Organization["id"];
  isNewAsset?: boolean;
}): Promise<boolean> {
  try {
    if (!isNewAsset) {
      await assertAssetsAreNotArchived({
        assetIds: [assetId],
        organizationId,
        actorUserId: userId,
      });
    }

    const fileData = await parseFileFormData({
      request,
      bucketName: "assets",
      newFileName: `${userId}/${assetId}/main-image-${dateTimeInUnix(
        Date.now()
      )}`,
      resizeOptions: {
        width: 1200,
        withoutEnlargement: true,
      },
      generateThumbnail: true,
      thumbnailSize: 108,
      maxFileSize: ASSET_MAX_IMAGE_UPLOAD_SIZE,
    });

    const image = fileData.get("mainImage") as string | null;

    if (!image) {
      return false;
    }

    let mainImagePath: string;
    let thumbnailPath: string | null = null;

    try {
      const parsedImage = JSON.parse(image);
      if (parsedImage.originalPath) {
        mainImagePath = parsedImage.originalPath;
        thumbnailPath = parsedImage.thumbnailPath;
      } else {
        mainImagePath = image;
      }
    } catch {
      mainImagePath = image;
    }

    const signedUrl = await createSignedUrl({ filename: mainImagePath });
    let thumbnailSignedUrl: string | null = null;

    if (thumbnailPath) {
      thumbnailSignedUrl = await createSignedUrl({ filename: thumbnailPath });
    }

    await updateAsset({
      id: assetId,
      mainImage: signedUrl,
      thumbnailImage: thumbnailSignedUrl,
      mainImageExpiration: threeDaysFromNow(),
      userId,
      organizationId,
      request,
    });

    if (!isNewAsset) {
      await deleteOtherImages({
        userId,
        assetId,
        data: { path: mainImagePath },
      });
    }

    return true;
  } catch (cause) {
    const isShelfError = isLikeShelfError(cause);
    throw new ShelfError({
      cause,
      message: isShelfError
        ? cause.message
        : "Something went wrong while updating asset main image",
      additionalData: { assetId, userId, field: "mainImage" },
      label,
    });
  }
}

function extractMainImageName(path: string): string | null {
  const match = path.match(/main-image-[\w-]+\.\w+/);
  if (match) {
    return match[0];
  } else {
    const matchNoExt = path.match(/main-image-[\w-]+/);
    return matchNoExt ? matchNoExt[0] : null;
  }
}

export async function deleteOtherImages({
  userId,
  assetId,
  data,
}: {
  userId: string;
  assetId: string;
  data: { path: string };
}): Promise<void> {
  try {
    if (!data?.path) {
      return;
    }

    const currentImage = extractMainImageName(data.path);
    if (!currentImage) {
      return;
    }

    const currentThumbnail = currentImage.includes(".")
      ? currentImage.replace(/(\.[^.]+)$/, "-thumbnail$1")
      : `${currentImage}-thumbnail`;

    const { data: deletedImagesData, error: deletedImagesError } =
      await getSupabaseAdmin()
        .storage.from("assets")
        .list(`${userId}/${assetId}`);

    if (deletedImagesError) {
      throw new ShelfError({
        cause: deletedImagesError,
        message: "Failed to fetch images",
        additionalData: { userId, assetId, currentImage, data },
        label,
      });
    }

    const imagesToDelete = (
      deletedImagesData?.map((image) => image.name) || []
    ).filter(
      (image) =>
        image !== currentImage && image !== currentThumbnail
    );

    await Promise.all(
      imagesToDelete.map((image) =>
        getSupabaseAdmin()
          .storage.from("assets")
          .remove([`${userId}/${assetId}/${image}`])
      )
    );
  } catch (cause) {
    Logger.error(
      new ShelfError({
        cause,
        title: "Oops, deletion of other asset images failed",
        message: "Something went wrong while deleting other asset images",
        additionalData: { assetId, userId },
        label,
        shouldBeCaptured: false,
      })
    );
  }
}

export async function uploadDuplicateAssetMainImage(
  mainImageUrl: string,
  assetId: string,
  userId: string
) {
  try {
    const originalPath = extractStoragePath(mainImageUrl, "assets");

    if (!originalPath) {
      throw new ShelfError({
        cause: null,
        message: "Failed to extract asset image path for duplication",
        additionalData: { mainImageUrl, assetId, userId },
        label,
        shouldBeCaptured: false,
      });
    }

    const { data: originalFile, error: downloadError } =
      await getSupabaseAdmin().storage.from("assets").download(originalPath);

    if (downloadError) {
      throw new ShelfError({
        cause: downloadError,
        message: "Failed to download asset image for duplication",
        additionalData: { originalPath, assetId, userId },
        label,
      });
    }

    const arrayBuffer = await originalFile.arrayBuffer();
    const imageBuffer = Buffer.from(arrayBuffer);
    const detectedFormat = detectImageFormat(imageBuffer);

    if (!detectedFormat) {
      throw new ShelfError({
        cause: null,
        message: "Unsupported image format for asset duplication",
        additionalData: { originalPath, assetId, userId },
        label,
        shouldBeCaptured: false,
      });
    }

    const { data, error } = await getSupabaseAdmin()
      .storage.from("assets")
      .upload(
        `${userId}/${assetId}/main-image-${dateTimeInUnix(Date.now())}`,
        imageBuffer,
        { contentType: detectedFormat, upsert: true }
      );

    if (error) {
      throw error;
    }
    await deleteOtherImages({ userId, assetId, data });
    return await createSignedUrl({ filename: data.path });
  } catch (cause) {
    throw new ShelfError({
      cause,
      title: "Oops, duplicating failed",
      message: "Something went wrong while uploading the image",
      additionalData: { mainImageUrl, assetId, userId },
      label,
    });
  }
}

async function deleteDuplicatesAfterFailure({
  assetIds,
  organizationId,
  userId,
  originalAssetId,
}: {
  assetIds: Asset["id"][];
  organizationId: Organization["id"];
  userId: User["id"];
  originalAssetId: Asset["id"];
}) {
  for (const id of assetIds) {
    try {
      await deleteAsset({ id, organizationId, actorUserId: userId });
    } catch (cause) {
      Logger.error(
        new ShelfError({
          cause,
          message:
            "Could not delete a copy after duplicating an asset failed part-way",
          additionalData: { assetId: id, originalAssetId, organizationId },
          label,
        })
      );
    }
  }
}

export async function duplicateAsset({
  asset,
  userId,
  amountOfDuplicates,
  organizationId,
}: {
  asset: Prisma.AssetGetPayload<{
    include: {
      custody: { include: { custodian: true } };
      tags: true;
      customFields: true;
      assetLocations: { select: { location: { select: { id: true } } } };
    };
  }>;
  userId: string;
  amountOfDuplicates: number;
  organizationId: string;
}) {
  try {
    const duplicatedAssets: Awaited<ReturnType<typeof createAsset>>[] = [];

    const copiedTagIds = asset.tags.map((tag) => tag.id);
    await assertTagsBelongToOrg({ tagIds: copiedTagIds, organizationId });

    const customFields = await getActiveCustomFields({
      organizationId,
      includeAllCategories: true,
    });

    const isPool = isQuantityTracked(asset);

    if (asset.archivedAt) {
      throw new ShelfError({
        cause: null,
        title: "设备已归档",
        message: archivedAssetsRefusal({
          titles: [asset.title],
          fix: "reinstate",
          canReinstate: await userCanReinstateAssets({
            userId,
            organizationId,
          }),
        }),
        additionalData: {
          assetId: asset.id,
          organizationId,
          archivedAssetIds: [asset.id],
          archivedAssetTitles: [asset.title],
        },
        label,
        status: 400,
        shouldBeCaptured: false,
      });
    }

    if (!canDuplicateAsset(asset)) {
      throw new ShelfError({
        cause: null,
        title: "No units to copy",
        message:
          "This asset has no units in stock, and a quantity-tracked asset needs at least 1. Add stock with Adjust quantity, then duplicate it.",
        additionalData: { assetId: asset.id, organizationId },
        label,
        status: 400,
        shouldBeCaptured: false,
      });
    }

    const payload = {
      title: `${asset.title}`,
      organizationId,
      description: asset.description,
      userId,
      categoryId: asset.categoryId,
      locationId: isPool
        ? undefined
        : getPrimaryLocation(asset)?.id ?? undefined,
      tags: { set: copiedTagIds.map((id) => ({ id })) },
      valuation: asset.valuation,
      availableToBook: asset.availableToBook,
      type: asset.type,
      assetModelId: isPool ? undefined : asset.assetModelId ?? undefined,
      ...(isPool && {
        quantity: asset.quantity,
        minQuantity: asset.minQuantity,
        consumptionType: asset.consumptionType,
        unitOfMeasure: asset.unitOfMeasure,
      }),
    };

    const activeFieldIds = new Set(customFields.map((field) => field.id));
    const copiedCustomFieldValues = asset.customFields
      .filter(({ customFieldId }) => activeFieldIds.has(customFieldId))
      .map(
        ({ customFieldId, value }) =>
          ({
            id: customFieldId,
            value: value as unknown as ShelfAssetCustomFieldValueType["value"],
          }) as ShelfAssetCustomFieldValueType
      );

    try {
      for (const i of [...Array(amountOfDuplicates)].keys()) {
        duplicatedAssets.push(
          await createAsset({
            ...payload,
            title: `${asset.title} (copy${
              amountOfDuplicates > 1 ? ` ${i + 1}` : ""
            })`,
            customFieldsValues: copiedCustomFieldValues,
            writeLocationNote: false,
          })
        );
      }
    } catch (cause) {
      await deleteDuplicatesAfterFailure({
        assetIds: duplicatedAssets.map(({ id }) => id),
        organizationId,
        userId,
        originalAssetId: asset.id,
      });
      throw cause;
    }

    const locationNotes = firstPlacementNotes(duplicatedAssets);
    if (locationNotes) await createAssetLocationMoveNotes(locationNotes);

    if (asset.mainImage) {
      for (const duplicatedAsset of duplicatedAssets) {
        try {
          const imagePath = await uploadDuplicateAssetMainImage(
            asset.mainImage,
            duplicatedAsset.id,
            userId
          );

          if (typeof imagePath === "string") {
            await assetDb.update({
              where: { id: duplicatedAsset.id },
              data: {
                mainImage: imagePath,
                mainImageExpiration: threeDaysFromNow(),
              },
            });
          }
        } catch (cause) {
          Logger.error(
            new ShelfError({
              cause,
              message: "Skipping duplicate asset image due to upload failure",
              additionalData: {
                assetId: duplicatedAsset.id,
                originalAssetId: asset.id,
                userId,
              },
              label,
              shouldBeCaptured: false,
            })
          );
        }
      }
    }

    return duplicatedAssets;
  } catch (cause) {
    rethrowIfClientError(cause);
    throw new ShelfError({
      cause,
      message: "Something went wrong while duplicating the asset",
      additionalData: { asset, userId, amountOfDuplicates, organizationId },
      label,
    });
  }
}

export async function getAllEntriesForCreateAndEdit({
  organizationId,
  request,
  defaults,
  tagUseFor,
}: {
  organizationId: Organization["id"];
  request: LoaderFunctionArgs["request"];
  defaults?: {
    category?: string | string[] | null;
    tag?: string | null;
    location?: string | null;
  };
  tagUseFor?: TagUseFor;
}) {
  const searchParams = getCurrentSearchParams(request);
  const categorySelected =
    searchParams.get("category") ?? defaults?.category ?? "";
  const locationSelected =
    searchParams.get("location") ?? defaults?.location ?? "";
  const getAllEntries = searchParams.getAll("getAll") as AllowedModelNames[];

  try {
    const [
      { categories, totalCategories },
      tags,
      { locations, totalLocations },
    ] = await Promise.all([
      getCategoriesForCreateAndEdit({
        request,
        organizationId,
        defaultCategory: defaults?.category,
      }),

      db.tag.findMany({
        where: {
          organizationId,
          OR: [
            { useFor: { isEmpty: true } },
            ...(tagUseFor ? [{ useFor: { has: tagUseFor } }] : []),
          ],
        },
        orderBy: { name: "asc" },
      }),

      getLocationsForCreateAndEdit({
        organizationId,
        request,
        defaultLocation: defaults?.location,
      }),
    ]);

    return {
      categories,
      totalCategories,
      tags,
      locations,
      totalLocations,
    };
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: "Fail to get all entries for create and edit",
      additionalData: {
        categorySelected,
        locationSelected,
        defaults,
        organizationId,
        getAllEntries,
      },
      label,
    });
  }
}

export async function getPaginatedAndFilterableAssets({
  request,
  organizationId,
  extraInclude,
  excludeCategoriesQuery = false,
  excludeTagsQuery = false,
  excludeLocationQuery = false,
  filters = "",
  bookableScope,
  canSeeAllCustody,
  userId,
  custodySearchScope,
  locationIdsOverride,
  honorArchivedView = false,
  honorLowStockFilter = false,
  includeCreatedByForTeamMemberIds = false,
}: {
  request: LoaderFunctionArgs["request"];
  organizationId: Organization["id"];
  kitId?: string | null;
  locationIdsOverride?: Location["id"][];
  extraInclude?: Prisma.AssetInclude;
  excludeCategoriesQuery?: boolean;
  excludeTagsQuery?: boolean;
  excludeLocationQuery?: boolean;
  filters?: string;

  bookableScope?: BookableListScope | null;
  canSeeAllCustody: boolean;
  userId?: string;
  custodySearchScope: CustodySearchScope;
  honorArchivedView?: boolean;
  honorLowStockFilter?: boolean;
  /**
   * When set, the custodian filter also matches assets created by the given
   * ids. Used by the personal "My assets" list, which shows both assets the
   * user created and assets assigned to them.
   */
  includeCreatedByForTeamMemberIds?: boolean;
}) {
  const currentFilterParams = new URLSearchParams(filters || "");
  const searchParams = filters
    ? currentFilterParams
    : getCurrentSearchParams(request);

  const paramsValues = getParamsValues(searchParams);
  const getAllEntries = searchParams.getAll("getAll") as AllowedModelNames[];
  const {
    page,
    perPageParam,
    orderBy,
    orderDirection,
    search,
    categoriesIds,
    tagsIds,
    locationIds,
    teamMemberIds,
  } = paramsValues;

  const cookie = await updateCookieWithPerPage(request, perPageParam);
  const { perPage } = cookie;

  const scopedTeamMemberIds = await scopeCustodianFilterIds({
    teamMemberIds,
    canSeeAllCustody,
    userId: userId ?? "",
    organizationId,
  });

  try {
    const [
      {
        tags,
        totalTags,
        categories,
        totalCategories,
        locations,
        totalLocations,
        assetModels,
        totalAssetModels,
      },
      teamMembersData,
      { assets, totalAssets },
    ] = await Promise.all([
      getEntitiesWithSelectedValues({
        organizationId,
        allSelectedEntries: getAllEntries,
        selectedCategoryIds: categoriesIds,
        selectedTagIds: tagsIds,
        selectedLocationIds: locationIds,
      }),
      getTeamMemberForCustodianFilter({
        organizationId,
        selectedTeamMembers: scopedTeamMemberIds,
        getAll: getAllEntries.includes("teamMember"),
        filterByUserId: !canSeeAllCustody,
        userId,
      }),
      getAssets({
        ...resolveAssetListFilters({
          organizationId,
          searchParams,
          teamMemberIds: scopedTeamMemberIds,
          custodySearchScope,
          bookableScope,
          locationIdsOverride,
          honorArchivedView,
          honorLowStockFilter,
          includeCreatedByForTeamMemberIds,
        }),
        page,
        perPage,
        orderBy,
        orderDirection,
        extraInclude,
      }),
    ]);

    const totalPages = Math.ceil(totalAssets / perPage);

    return {
      page,
      perPage,
      search,
      totalAssets,
      totalCategories,
      totalTags,
      categories: excludeCategoriesQuery ? [] : categories,
      tags: excludeTagsQuery ? [] : tags,
      assets,
      totalPages,
      cookie,
      locations: excludeLocationQuery ? [] : locations,
      totalLocations,
      assetModels,
      totalAssetModels,
      ...teamMembersData,
    };
  } catch (cause) {
    rethrowIfClientError(cause);
    throw new ShelfError({
      cause,
      message: "Fail to fetch paginated and filterable assets",
      additionalData: {
        organizationId,
        excludeCategoriesQuery,
        excludeTagsQuery,
        paramsValues,
        getAllEntries,
      },
      label,
    });
  }
}

export async function createCustomFieldChangeNote({
  customFieldName,
  previousValue,
  newValue,
  firstName,
  lastName,
  displayName,
  assetId,
  userId,
  organizationId,
  isFirstTimeSet,
}: {
  customFieldName: string;
  previousValue?: string | null;
  newValue?: string | null;
  firstName: string;
  lastName: string;
  displayName?: string | null;
  assetId: Asset["id"];
  userId: User["id"];
  organizationId: Organization["id"];
  isFirstTimeSet: boolean;
}) {
  try {
    const message = getCustomFieldUpdateNoteContent({
      customFieldName,
      previousValue,
      newValue,
      userId,
      firstName,
      lastName,
      displayName,
      isFirstTimeSet,
    });

    if (!message) {
      return;
    }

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
        "Something went wrong while creating a custom field change note. Please try again or contact support",
      additionalData: { userId, assetId, customFieldName },
      label,
    });
  }
}

type ParsedQtyTrackedCsvRow = {
  type: AssetType | undefined;
  quantity: number | undefined;
  minQuantity: number | undefined;
  unitOfMeasure: string | undefined;
  consumptionType: ConsumptionType | undefined;
};

function parseQtyTrackedCsvRow(
  asset: CreateAssetFromContentImportPayload
): ParsedQtyTrackedCsvRow {
  return validateQtyTrackedFields(
    {
      type: asset.type,
      quantity: asset.quantity,
      minQuantity: asset.minQuantity,
      unitOfMeasure: asset.unitOfMeasure,
      consumptionType: asset.consumptionType,
    },
    { kind: "create" },
    {
      rowLabel: `asset "${asset.title}"`,
      additionalData: { assetKey: asset.key },
    }
  );
}

export async function createAssetsFromContentImport({
  data,
  userId,
  organizationId,
  canUseBarcodes,
}: {
  data: CreateAssetFromContentImportPayload[];
  userId: User["id"];
  organizationId: Organization["id"];
  canUseBarcodes?: boolean;
}) {
  try {
    const existingCustomFields = await db.customField.findMany({
      where: { organizationId, deletedAt: null },
      select: { name: true, type: true, format: true },
    });

    const { errors: rowErrors, totalErrors } = validateContentImportRows({
      data,
      existingCustomFields,
    });

    if (rowErrors.length > 0) {
      throw new ShelfError({
        cause: null,
        title: "Import file has errors",
        message: `Found ${totalErrors} problem${
          totalErrors === 1 ? "" : "s"
        } in your file. Nothing was imported. Fix the rows below and upload again.`,
        additionalData: {
          userId,
          organizationId,
          rowErrors,
          totalErrors,
        },
        label: "Assets",
        status: 400,
        shouldBeCaptured: false,
      });
    }

    const imageCache = new LRUCache<string, CachedImage>({
      maxSize: importImageCacheServer.MAX_CACHE_SIZE,
      sizeCalculation: (value) => {
        const size = value?.size || 0;
        return typeof size === "number" && size > 0 ? size : 1;
      },
    });

    const qrCodesPerAsset = await parseQrCodesFromImportData({
      data,
      organizationId,
      userId,
    });

    const hasBarcodesData = importDataHasBarcodes(data);

    if (hasBarcodesData && !canUseBarcodes) {
      throw new ShelfError({
        cause: null,
        message:
          "Your workspace doesn't have barcodes enabled. Please contact sales to learn more about barcodes.",
        additionalData: { userId, organizationId },
        label: "Assets",
        status: 403,
        shouldBeCaptured: false,
      });
    }

    const barcodesPerAsset = canUseBarcodes
      ? await parseBarcodesFromImportData({
          data,
          organizationId,
          userId,
        })
      : [];

    await validateKitCustodyConflicts({
      data,
      organizationId,
    });

    const [
      kits,
      categories,
      locations,
      teamMembers,
      tags,
      { customFields },
      assetModels,
    ] = await Promise.all([
      createKitsIfNotExists({
        data,
        userId,
        organizationId,
      }),
      createCategoriesIfNotExists({
        data,
        userId,
        organizationId,
      }),
      createLocationsIfNotExists({
        data,
        userId,
        organizationId,
      }),
      createTeamMemberIfNotExists({
        data,
        organizationId,
      }),
      createTagsIfNotExists({
        data,
        userId,
        organizationId,
      }),
      createCustomFieldsIfNotExists({
        data,
        organizationId,
        userId,
      }),
      createAssetModelsIfNotExists({
        data,
        userId,
        organizationId,
      }),
    ]);

    const modelDefaults = await getAssetModelsDefaults({
      assetModelIds: [...new Set(Object.values(assetModels ?? {}))],
      organizationId,
    });

    for (const asset of data) {
      const assetId = id(LEGACY_CUID_LENGTH);

      const customFieldsValues: ShelfAssetCustomFieldValueType[] =
        Object.entries(asset).reduce((res, [key, val]) => {
          if (!key.startsWith("cf:")) {
            return res;
          }

          if (
            val === undefined ||
            val === null ||
            (typeof val === "string" && val.trim() === "")
          ) {
            return res;
          }

          const { name } = getDefinitionFromCsvHeader(key);
          const definition = customFields[name];

          if (!definition?.id) {
            return res;
          }

          try {
            const value = buildCustomFieldValue(
              { raw: asset[key] },
              definition
            );

            if (value) {
              res.push({
                id: definition.id,
                value,
              } as ShelfAssetCustomFieldValueType);
            }
          } catch (error) {
            const isNumericField =
              definition.type === "AMOUNT" || definition.type === "NUMBER";

            if (isNumericField) {
              let message: string;

              if (isLikeShelfError(error)) {
                const hasAssetContext =
                  error.additionalData && "assetKey" in error.additionalData;

                if (hasAssetContext) {
                  message = error.message;
                } else {
                  message = error.message.replace(
                    /^(Custom field '[^']+')(:)/,
                    `$1 (asset: '${asset.title}')$2`
                  );
                }
              } else {
                message = formatInvalidNumericCustomFieldMessage(
                  definition.name,
                  asset[key],
                  { assetTitle: asset.title }
                );
              }

              throw new ShelfError({
                cause: error,
                label,
                message,
                additionalData: {
                  assetKey: asset.key,
                  customFieldId: definition.id,
                  customFieldType: definition.type,
                  rawValue: asset[key],
                  ...(isLikeShelfError(error) && error.additionalData),
                },
                shouldBeCaptured: false,
              });
            }

            throw error;
          }

          return res;
        }, [] as ShelfAssetCustomFieldValueType[]);

      let mainImage: string | undefined;
      let mainImageExpiration: Date | undefined;

      if (asset.imageUrl) {
        try {
          if (!isValidImageUrl(asset.imageUrl)) {
            throw new ShelfError({
              cause: null,
              message:
                "Image URL must be a valid http(s) URL, including the https:// prefix.",
              additionalData: { url: asset.imageUrl },
              label: "Assets",
              shouldBeCaptured: false,
            });
          }
          const filename = `${userId}/${assetId}/main-image-${dateTimeInUnix(
            Date.now()
          )}`;

          const path = await uploadImageFromUrl(
            asset.imageUrl,
            {
              filename,
              contentType: "image/jpeg",
              bucketName: "assets",
              resizeOptions: {
                width: 1200,
                withoutEnlargement: true,
              },
            },
            imageCache
          );

          if (path) {
            mainImage = await createSignedUrl({ filename: path });
            mainImageExpiration = threeDaysFromNow();
          }
        } catch (cause) {
          const isShelfError = isLikeShelfError(cause);

          Logger.error(
            new ShelfError({
              cause,
              message: isShelfError
                ? `${cause?.message} for asset: ${asset.title}`
                : `Unexpected error during image processing for asset ${asset.title}`,
              additionalData: { imageUrl: asset.imageUrl, assetId },
              label: "Assets",
            })
          );

          mainImage = undefined;
          mainImageExpiration = undefined;
        }
      }

      const assetBarcodes =
        barcodesPerAsset.find((item) => item.key === asset.key)?.barcodes || [];

      const kitKey = asset.kit?.trim();
      const kitId = kitKey ? kits?.[kitKey]?.id : undefined;
      if (kitKey && !kitId) {
        throw new ShelfError({
          cause: null,
          message: `Kit "${kitKey}" could not be resolved for asset "${asset.title}". Please verify the kit column values in your CSV.`,
          additionalData: {
            assetKey: asset.key,
            assetTitle: asset.title,
            kit: kitKey,
          },
          label: "Assets",
          shouldBeCaptured: false,
          status: 400,
        });
      }

      const custodianKey = asset.custodian?.trim();
      const custodianId = custodianKey
        ? teamMembers?.[custodianKey]?.id
        : undefined;
      if (custodianKey && !custodianId) {
        throw new ShelfError({
          cause: null,
          message: `Custodian "${custodianKey}" could not be resolved for asset "${asset.title}". Please verify the custodian column values in your CSV.`,
          additionalData: {
            assetKey: asset.key,
            assetTitle: asset.title,
            custodian: custodianKey,
          },
          label: "Assets",
          shouldBeCaptured: false,
          status: 400,
        });
      }

      const { name: modelKey, id: assetModelId } = resolveImportedAssetModel({
        cell: asset.assetModel,
        models: assetModels,
      });
      if (modelKey && !assetModelId) {
        throw new ShelfError({
          cause: null,
          message: `Asset model "${modelKey}" could not be resolved for asset "${asset.title}". Please verify the assetModel column values in your CSV.`,
          additionalData: {
            assetKey: asset.key,
            assetTitle: asset.title,
            assetModel: modelKey,
          },
          label: "Assets",
          shouldBeCaptured: false,
          status: 400,
        });
      }

      const { type, quantity, minQuantity, unitOfMeasure, consumptionType } =
        parseQtyTrackedCsvRow(asset);


      let categoryId = asset.category ? categories?.[asset.category] : null;
      let valuation: number | null = asset.valuation ? +asset.valuation : null;
      const joinedModel = assetModelId
        ? modelDefaults.get(assetModelId)
        : undefined;
      if (joinedModel) {
        const fill = planModelDefaultFill({
          model: joinedModel,
          current: {
            categoryId: categoryId ?? null,
            valuation,
            customFieldIdsWithValue: new Set(
              customFieldsValues.map((value) => value.id)
            ),
          },
        });
        categoryId = fill.categoryId ?? categoryId;
        valuation = fill.valuation ?? valuation;
        for (const fieldDefault of fill.customFields) {
          customFieldsValues.push({
            id: fieldDefault.customFieldId,
            value: fieldDefault.value,
          } as ShelfAssetCustomFieldValueType);
        }
      }

      await createAsset({
        id: assetId,
        qrId: qrCodesPerAsset.find((item) => item?.key === asset.key)?.qrId,
        organizationId,
        title: asset.title,
        description: asset.description || "",
        userId,
        kitId,
        categoryId,
        locationId: asset.location ? locations?.[asset.location] : undefined,
        custodian: kitId ? undefined : custodianId,
        tags:
          asset?.tags && asset.tags.length > 0
            ? {
                set: asset.tags
                  .filter((t) => tags[t])
                  .map((t) => ({ id: tags[t] })),
              }
            : undefined,
        valuation,
        customFieldsValues,
        availableToBook: asset?.bookable !== "no",
        mainImage: mainImage || null,
        mainImageExpiration: mainImageExpiration || null,
        barcodes: assetBarcodes.length > 0 ? assetBarcodes : undefined,
        assetModelId,
        type,
        quantity,
        minQuantity,
        unitOfMeasure,
        consumptionType,
      });
    }

    await setKitCustodyAfterAssetImport({
      data,
      kits,
      teamMembers,
      userId,
      organizationId,
    });

    return true;
  } catch (cause) {
    const isShelfError = isLikeShelfError(cause);
    const rawConstraintMessage = (() => {
      if (isShelfError && cause.cause instanceof Error) {
        return cause.cause.message;
      }

      if (cause instanceof Error) {
        return cause.message;
      }

      return undefined;
    })();

    if (
      rawConstraintMessage &&
      rawConstraintMessage.includes("AssetCustomFieldValue") &&
      rawConstraintMessage.includes("ensure_value_structure_and_types")
    ) {
      throw new ShelfError({
        cause,
        label,
        message:
          "We were unable to save numeric custom field values. Please ensure AMOUNT and NUMBER fields use plain numbers without currency symbols or letters (e.g., 600.00).",
        additionalData: {
          userId,
          organizationId,
          ...(isShelfError && cause.additionalData),
        },
        shouldBeCaptured: false,
        status: 400,
      });
    }

    throw new ShelfError({
      cause,
      message: isShelfError
        ? cause?.message
        : "Something went wrong while creating assets from content import",
      additionalData: {
        userId,
        organizationId,
        ...(isShelfError && cause.additionalData),
      },
      label,
    });
  }
}

function buildAvailableToBookChangeEvent({
  organizationId,
  userId,
  assetId,
  availableToBook,
}: {
  organizationId: Asset["organizationId"];
  userId: User["id"];
  assetId: Asset["id"];
  availableToBook: boolean;
}): FieldChangeEventInput {
  return {
    organizationId,
    actorUserId: userId,
    action: "ASSET_AVAILABLE_TO_BOOK_CHANGED",
    entityType: "ASSET",
    entityId: assetId,
    assetId,
    field: "availableToBook",
    fromValue: !availableToBook,
    toValue: availableToBook,
  };
}

export async function updateAssetBookingAvailability({
  id,
  availableToBook,
  organizationId,
  userId,
}: Pick<Asset, "id" | "availableToBook" | "organizationId"> & {
  userId: User["id"];
}) {
  try {
    await assertAssetsAreNotArchived({ assetIds: [id], organizationId });

    const userLink = await resolveUserLink({
      userId,
      loadUserForNotes: createLoadUserForNotes(userId),
    });

    return await db.$transaction(async (tx) => {
      await lockAssetsForArchiveGuard(tx, [id], organizationId);
      const before = await tx.asset.findUnique({
        where: { id, organizationId, archivedAt: null },
        select: { availableToBook: true },
      });

      const asset = await tx.asset.update({
        where: { id, organizationId, archivedAt: null },
        data: { availableToBook },
      });

      if (before && before.availableToBook !== availableToBook) {
        await createNote(
          {
            content: buildAvailableToBookChangeNote({
              userLink,
              availableToBook,
            }),
            type: "UPDATE",
            userId,
            assetId: id,
            organizationId,
          },
          tx
        );
        await recordEvent(
          buildAvailableToBookChangeEvent({
            organizationId,
            userId,
            assetId: id,
            availableToBook,
          }),
          tx
        );
      }

      return asset;
    });
  } catch (cause) {
    if (isLikeShelfError(cause)) {
      throw cause;
    }

    const archivedMidWrite = await archivedMidWriteError(
      cause,
      { id, organizationId },
      { id, organizationId }
    );
    if (archivedMidWrite) {
      throw archivedMidWrite;
    }

    throw maybeUniqueConstraintViolation(cause, "Asset", {
      additionalData: { id },
    });
  }
}

export function updateAssetsWithBookingCustodians<
  T extends Asset & {
    bookingAssets?: Array<{
      booking?: {
        id: string;
        status?: string;
        custodianTeamMember?: { name: string } | null;
        custodianUser?: {
          firstName: string | null;
          lastName: string | null;
          displayName: string | null;
          profilePicture: string | null;
        } | null;
        [key: string]: unknown;
      };
      [key: string]: unknown;
    }>;
  },
>(assets: T[]) {
  const checkedOutAssetIds = new Set(
    assets.filter((a) => a.status === "CHECKED_OUT").map((a) => a.id)
  );

  if (checkedOutAssetIds.size === 0) {
    return assets;
  }

  return assets.map((a) => {
    if (!checkedOutAssetIds.has(a.id)) {
      return a;
    }

    const bookingAsset =
      a.bookingAssets?.find(
        (ba) =>
          "booking" in ba &&
          ba.booking &&
          "status" in ba.booking &&
          (ba.booking.status === "ONGOING" || ba.booking.status === "OVERDUE")
      ) ?? a.bookingAssets?.[0];
    const booking = bookingAsset?.booking;
    const custodianUser = booking?.custodianUser;
    const custodianTeamMember = booking?.custodianTeamMember;

    if (custodianUser) {
      return {
        ...a,
        custody: {
          custodian: {
            name: resolveUserDisplayName(custodianUser),
            user: {
              firstName: custodianUser.firstName || "",
              lastName: custodianUser.lastName || "",
              profilePicture: custodianUser.profilePicture || null,
            },
          },
        },
      };
    }

    if (custodianTeamMember) {
      return {
        ...a,
        custody: {
          custodian: {
            name: custodianTeamMember.name,
          },
        },
      };
    }

    Logger.warn(
      new ShelfError({
        cause: null,
        message: "Couldn't find custodian for asset",
        additionalData: { assetId: a.id, status: a.status },
        label,
      })
    );

    return a;
  });
}

export function isStorageObjectNotFound(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;

  if (
    "additionalData" in error &&
    error.additionalData &&
    typeof error.additionalData === "object" &&
    "errorMessage" in error.additionalData &&
    typeof error.additionalData.errorMessage === "string" &&
    error.additionalData.errorMessage.toLowerCase().includes("object not found")
  ) {
    return true;
  }

  if ("cause" in error && error.cause) {
    if (
      error.cause instanceof Error &&
      error.cause.message.toLowerCase().includes("object not found")
    ) {
      return true;
    }
    return isStorageObjectNotFound(error.cause);
  }

  return false;
}

export const ASSET_IMAGE_RESIGN_LIMITS = {
  maxRefreshes: 100,
  timeBudgetMs: 2_500,
} as const;

type ResignableAssetImageRow = {
  id: string;
  mainImage: string | null;
  mainImageExpiration: Date | null;
  thumbnailImage?: string | null;
};

type AssetImageResignBounds = {
  maxRefreshes?: number;
  timeBudgetMs?: number;
};

export async function refreshExpiredAssetImages<
  T extends ResignableAssetImageRow & { organizationId: string },
>(
  assets: T[],
  options?: AssetImageResignBounds & { organizationId?: string }
): Promise<T[]>;
export async function refreshExpiredAssetImages<
  T extends ResignableAssetImageRow,
>(
  assets: T[],
  options: AssetImageResignBounds & { organizationId: string }
): Promise<T[]>;
export async function refreshExpiredAssetImages(
  assets: Array<ResignableAssetImageRow & { organizationId?: string }>,
  options: AssetImageResignBounds & { organizationId?: string } = {}
): Promise<Array<ResignableAssetImageRow & { organizationId?: string }>> {
  const now = new Date();
  const seenIds = new Set<string>();
  const expiredAssets = assets
    .filter(
      (a) =>
        a.mainImage &&
        a.mainImageExpiration &&
        new Date(a.mainImageExpiration) < now
    )
    .filter((a) => {
      if (seenIds.has(a.id)) return false;
      seenIds.add(a.id);
      return true;
    })
    .slice(0, options.maxRefreshes)
    .flatMap((a) => {
      const ownerOrganizationId = a.organizationId ?? options.organizationId;
      return ownerOrganizationId ? [{ ...a, ownerOrganizationId }] : [];
    });

  if (expiredAssets.length === 0) return assets;

  const BATCH_SIZE = 10;
  const BACKOFF_SECONDS = 30;

  const pendingWrites: Array<{
    assetId: string;
    args: Prisma.AssetUpdateManyArgs;
  }> = [];

  const applyBackoff = (asset: (typeof expiredAssets)[number]) => {
    const backoffExpiration = new Date(Date.now() + BACKOFF_SECONDS * 1000);
    pendingWrites.push({
      assetId: asset.id,
      args: {
        where: {
          id: asset.id,
          organizationId: asset.ownerOrganizationId,
          mainImage: asset.mainImage,
        },
        data: { mainImageExpiration: backoffExpiration },
      },
    });
  };

  const refreshAsset = async (asset: (typeof expiredAssets)[number]) => {
    try {
      const mainImagePath = extractStoragePath(asset.mainImage!, "assets");
      if (!mainImagePath) {
        applyBackoff(asset);
        return null;
      }

      const thumbnailPath = asset.thumbnailImage
        ? extractStoragePath(asset.thumbnailImage, "assets")
        : null;

      const [newMainImageUrl, newThumbnailUrl] = await Promise.all([
        createSignedUrl({
          filename: mainImagePath,
          bucketName: "assets",
        }),
        thumbnailPath
          ? createSignedUrl({
              filename: thumbnailPath,
              bucketName: "assets",
            }).catch(() => {
              Logger.info(
                `Failed to refresh thumbnail for asset ${asset.id}, proceeding with mainImage only`
              );
              return null;
            })
          : Promise.resolve(null),
      ]);

      const newExpiration = threeDaysFromNow();

      const updateData: {
        mainImage: string;
        mainImageExpiration: Date;
        thumbnailImage?: string;
      } = {
        mainImage: newMainImageUrl,
        mainImageExpiration: newExpiration,
      };

      if (newThumbnailUrl) {
        updateData.thumbnailImage = newThumbnailUrl;
      }

      pendingWrites.push({
        assetId: asset.id,
        args: {
          where: {
            id: asset.id,
            organizationId: asset.ownerOrganizationId,
            mainImage: asset.mainImage,
            ...(updateData.thumbnailImage !== undefined
              ? { thumbnailImage: asset.thumbnailImage }
              : {}),
          },
          data: updateData,
        },
      });

      return {
        id: asset.id,
        mainImage: newMainImageUrl,
        mainImageExpiration: newExpiration,
        ...(newThumbnailUrl ? { thumbnailImage: newThumbnailUrl } : {}),
      };
    } catch (error) {
      if (isStorageObjectNotFound(error)) {
        Logger.info(
          `Image file not found in storage for asset ${asset.id}, applying backoff`
        );
        applyBackoff(asset);
        return null;
      }

      const shouldCapture =
        error &&
        typeof error === "object" &&
        "shouldBeCaptured" in error &&
        typeof error.shouldBeCaptured === "boolean"
          ? error.shouldBeCaptured
          : true;

      Logger.error(
        new ShelfError({
          cause: error,
          message: `Failed to refresh expired image URLs for asset ${asset.id}`,
          additionalData: { assetId: asset.id },
          label: "Assets",
          shouldBeCaptured: shouldCapture,
        })
      );

      applyBackoff(asset);
      throw error;
    }
  };

  const refreshResults: PromiseSettledResult<{
    id: string;
    mainImage: string;
    mainImageExpiration: Date;
    thumbnailImage?: string;
  } | null>[] = [];

  const startedAt = Date.now();
  for (let i = 0; i < expiredAssets.length; i += BATCH_SIZE) {
    if (
      i > 0 &&
      options.timeBudgetMs !== undefined &&
      Date.now() - startedAt >= options.timeBudgetMs
    ) {
      break;
    }
    const batch = expiredAssets.slice(i, i + BATCH_SIZE);
    const batchResults = await Promise.allSettled(
      batch.map((asset) => refreshAsset(asset))
    );
    refreshResults.push(...batchResults);
  }

  const refreshedMap = new Map<
    string,
    {
      mainImage: string;
      mainImageExpiration: Date;
      thumbnailImage?: string;
    }
  >();
  for (const result of refreshResults) {
    if (result.status === "fulfilled" && result.value) {
      const entry: {
        mainImage: string;
        mainImageExpiration: Date;
        thumbnailImage?: string;
      } = {
        mainImage: result.value.mainImage,
        mainImageExpiration: result.value.mainImageExpiration,
      };
      if (result.value.thumbnailImage) {
        entry.thumbnailImage = result.value.thumbnailImage;
      }
      refreshedMap.set(result.value.id, entry);
    }
  }

  if (pendingWrites.length > 0) {
    void Promise.all(
      pendingWrites.map(({ assetId, args }) =>
        withBackgroundWriteSlot(() => assetDb.updateMany(args)).catch(
          (error: unknown) => {
            Logger.warn(
              new ShelfError({
                cause: error,
                message:
                  "Background persist of refreshed asset image URLs failed",
                additionalData: { assetId },
                label: "Assets",
                shouldBeCaptured: false,
              })
            );
          }
        )
      )
    ).catch(() => {
    });
  }

  return assets.map((a) => {
    const refreshed = refreshedMap.get(a.id);
    if (refreshed) {
      return { ...a, ...refreshed };
    }
    return a;
  });
}

export async function bulkDeleteAssets({
  assetIds,
  organizationId,
  userId,
  currentSearchParams,
  settings,
  lastAuditDateAccess,
  bookableScope,
  confirmation,
  timeZone = "UTC",
}: {
  assetIds: Asset["id"][];
  organizationId: Asset["organizationId"];
  userId: User["id"];
  currentSearchParams?: string | null;
  settings: AssetIndexSettings;
  lastAuditDateAccess: LastAuditDateAccess;
  bookableScope: BookableListScope | null;
  confirmation: string | null | undefined;
  timeZone?: string;
}) {
  try {
    const resolvedIds = await resolveAssetIdsForBulkOperation({
      assetIds,
      organizationId,
      currentSearchParams,
      settings,
      allowedTeamMemberIds: "all",
      custodySearchScope: "all",
      timeZone,
      honorArchivedView: true,
      lastAuditDateAccess,
      bookableScope,
    });

    const assets = await assetDb.findMany({
      where: {
        id: { in: resolvedIds },
        organizationId,
      },
      select: { id: true, title: true },
    });

    assertBulkDeleteConfirmed({
      selectedIds: assetIds,
      confirmation,
      matchedCount: assets.length,
      noun: { one: "asset", many: "assets" },
      label,
    });

    try {
      await db.$transaction(
        async (tx) => {
          if (assets.length > 0) {
            await recordEvents(
              assets.map((asset) => ({
                organizationId,
                actorUserId: userId,
                action: "ASSET_DELETED" as const,
                entityType: "ASSET" as const,
                entityId: asset.id,
                assetId: asset.id,
                meta: { title: asset.title },
              })),
              tx
            );
          }

          await tx.asset.deleteMany({
            where: { id: { in: assets.map((asset) => asset.id) } },
          });
        },
        { timeout: 15000 }
      );

      void removeImageFilesOfDeletedAssets({
        assetIds: assets.map((asset) => asset.id),
        organizationId,
      });
    } catch (cause) {
      throw new ShelfError({
        cause,
        message:
          "Something went wrong while deleting assets. The transaction was failed.",
        label: "Assets",
      });
    }
  } catch (cause) {
    rethrowIfClientError(cause);

    const message =
      cause instanceof ShelfError
        ? cause.message
        : "Something went wrong while bulk deleting assets";

    throw new ShelfError({
      cause,
      message,
      additionalData: { assetIds, organizationId },
      label,
    });
  }
}

export async function bulkCheckOutAssets({
  userId,
  custodyAssign,
  assetIds,
  custodianId,
  custodianName,
  organizationId,
  currentSearchParams,
  settings,
  lastAuditDateAccess,
  bookableScope,
  timeZone = "UTC",
  allowedTeamMemberIds,
  custodySearchScope,
}: {
  userId: User["id"];
  custodyAssign: RoleAccess["custody"]["assign"];
  assetIds: Asset["id"][];
  custodianId: TeamMember["id"];
  custodianName: TeamMember["name"];
  organizationId: Asset["organizationId"];
  currentSearchParams?: string | null;
  settings: AssetIndexSettings;
  lastAuditDateAccess: LastAuditDateAccess;
  bookableScope: BookableListScope | null;
  timeZone?: string;
  allowedTeamMemberIds: AllowedCustodianFilterIds;
  custodySearchScope: CustodySearchScope;
}) {
  try {
    const resolvedIds = await resolveAssetIdsForBulkOperation({
      assetIds,
      organizationId,
      currentSearchParams,
      settings,
      allowedTeamMemberIds,
      custodySearchScope,
      timeZone,
      lastAuditDateAccess,
      bookableScope,
    });

    const [allAssets, user, custodianTeamMember] = await Promise.all([
      assetDb.findMany({
        where: {
          id: { in: resolvedIds },
          organizationId,
          archivedAt: null,
        },
        select: { id: true, title: true, status: true, type: true },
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

    if (custodyAssign === "self" && custodianTeamMember?.user?.id !== userId) {
      throw new ShelfError({
        cause: null,
        title: "Action not allowed",
        message: "Self user can only assign custody to themselves only.",
        additionalData: { userId, assetIds, custodianId },
        label: "Assets",
        status: 403,
        shouldBeCaptured: false,
      });
    }

    await assertAssetsAreNotArchived({
      assetIds: resolvedIds,
      organizationId,
      actorUserId: userId,
    });

    const assets = allAssets.filter((a) => a.type !== "QUANTITY_TRACKED");
    const skippedQuantityTracked = allAssets.length - assets.length;

    if (assets.length === 0 && skippedQuantityTracked > 0) {
      throw new ShelfError({
        cause: null,
        message:
          "All selected assets are quantity-tracked. Quantity-tracked assets must be assigned custody individually with a specific quantity.",
        label: "Assets",
        shouldBeCaptured: false,
        status: 400,
      });
    }

    const assetsNotAvailable = assets.some(
      (asset) => asset.status !== "AVAILABLE"
    );

    if (assetsNotAvailable) {
      throw new ShelfError({
        cause: null,
        message:
          "There are some unavailable assets. Please make sure you are selecting only available assets.",
        label: "Assets",
        shouldBeCaptured: false,
        status: 400,
      });
    }

    const assetIdsToCustody = assets.map((asset) => asset.id);

    await db.$transaction(async (tx) => {
      await lockAssetsForArchiveGuard(tx, resolvedIds, organizationId);
      await assertAssetsAreNotArchived(
        { assetIds: resolvedIds, organizationId, actorUserId: userId },
        tx
      );
      await assertTeamMemberBelongsToOrg(
        { teamMemberId: custodianId, organizationId },
        tx
      );

      await assertNotKitMembers(tx, assetIdsToCustody, organizationId);

      await tx.custody.deleteMany({
        where: { assetId: { in: assetIdsToCustody }, kitCustodyId: null },
      });

      await assertNoKitDerivedCustody(tx, assetIdsToCustody, organizationId);

      const statusUpdatedCount = await setCustodyDrivenAssetStatus(
        tx,
        assetIdsToCustody,
        organizationId,
        AssetStatus.IN_CUSTODY
      );

      if (statusUpdatedCount !== assetIdsToCustody.length) {
        throw new ShelfError({
          cause: null,
          title: "Asset is checked out",
          message:
            "Some of the selected assets were checked out while this action was in progress. No custody was assigned. Please refresh and try again.",
          additionalData: { userId, custodianId, assetIds: assetIdsToCustody },
          label: "Assets",
          status: 409,
          shouldBeCaptured: false,
        });
      }

      await tx.custody.createMany({
        data: assets.map((asset) => ({
          assetId: asset.id,
          teamMemberId: custodianId,
        })),
      });

      const actor = wrapUserLinkForNote({ ...user, id: userId });

      const custodianDisplay = custodianTeamMember
        ? wrapCustodianForNote({ teamMember: custodianTeamMember })
        :
          wrapNameForNote(custodianName);

      await tx.note.createMany({
        data: assets.map((asset) => ({
          content: `${actor} granted ${custodianDisplay} custody.`,
          type: "UPDATE",
          userId,
          assetId: asset.id,
        })),
      });

      await recordEvents(
        assets.map((asset) => ({
          organizationId,
          actorUserId: userId,
          action: "CUSTODY_ASSIGNED",
          entityType: "ASSET",
          entityId: asset.id,
          assetId: asset.id,
          teamMemberId: custodianId,
          targetUserId: custodianTeamMember?.user?.id ?? undefined,
        })),
        tx
      );
    });

    return { success: true, skippedQuantityTracked };
  } catch (cause) {
    const message =
      cause instanceof ShelfError
        ? cause.message
        : "Something went wrong while bulk checking out assets.";

    throw new ShelfError({
      cause,
      message,
      additionalData: { assetIds, custodianId },
      label,
    });
  }
}

export async function bulkCheckInAssets({
  userId,
  custodyAssign,
  assetIds,
  organizationId,
  currentSearchParams,
  settings,
  lastAuditDateAccess,
  bookableScope,
  timeZone = "UTC",
  allowedTeamMemberIds,
  custodySearchScope,
}: {
  userId: User["id"];
  custodyAssign: RoleAccess["custody"]["assign"];
  assetIds: Asset["id"][];
  organizationId: Asset["organizationId"];
  currentSearchParams?: string | null;
  settings: AssetIndexSettings;
  lastAuditDateAccess: LastAuditDateAccess;
  bookableScope: BookableListScope | null;
  timeZone?: string;
  allowedTeamMemberIds: AllowedCustodianFilterIds;
  custodySearchScope: CustodySearchScope;
}) {
  try {
    const resolvedIds = await resolveAssetIdsForBulkOperation({
      assetIds,
      organizationId,
      currentSearchParams,
      settings,
      allowedTeamMemberIds,
      custodySearchScope,
      timeZone,
      lastAuditDateAccess,
      bookableScope,
    });

    const [allAssets, user] = await Promise.all([
      assetDb.findMany({
        where: {
          id: { in: resolvedIds },
          organizationId,
        },
        select: {
          id: true,
          title: true,
          type: true,
          custody: {
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            select: { id: true, custodian: { include: { user: true } } },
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

    const assets = allAssets.filter((a) => a.type !== "QUANTITY_TRACKED");
    const skippedQuantityTracked = allAssets.length - assets.length;

    if (assets.length === 0 && skippedQuantityTracked > 0) {
      throw new ShelfError({
        cause: null,
        message:
          "All selected assets are quantity-tracked. Quantity-tracked assets must have custody released individually.",
        label: "Assets",
        shouldBeCaptured: false,
        status: 400,
      });
    }

    const hasAssetsWithoutCustody = assets.some(
      (asset) => !hasCustody(asset.custody)
    );

    if (hasAssetsWithoutCustody) {
      throw new ShelfError({
        cause: null,
        message:
          "There are some assets without custody. Please make sure you are selecting assets with custody.",
        label: "Assets",
        shouldBeCaptured: false,
        status: 400,
      });
    }

    if (
      custodyAssign === "self" &&
      assets.some((asset) =>
        (asset.custody ?? []).some((c) => c.custodian?.userId !== userId)
      )
    ) {
      throw new ShelfError({
        cause: null,
        title: "Action not allowed",
        message:
          "Self service user can only release custody of assets assigned to their user.",
        additionalData: { userId, assetIds },
        label: "Assets",
        status: 403,
        shouldBeCaptured: false,
      });
    }

    await db.$transaction(async (tx) => {
      await tx.custody.deleteMany({
        where: {
          assetId: { in: assets.map((asset) => asset.id) },
          kitCustodyId: null,
        },
      });

      await assertNoKitDerivedCustody(
        tx,
        assets.map((asset) => asset.id),
        organizationId
      );

      await tx.asset.updateMany({
        where: {
          id: { in: assets.map((asset) => asset.id) },
          status: { not: AssetStatus.CHECKED_OUT },
        },
        data: { status: AssetStatus.AVAILABLE },
      });

      await tx.note.createMany({
        data: assets.map((asset) => {
          const primaryCustody = getPrimaryCustody(asset.custody);
          const actorName = wrapNameForNote(
            `${user.firstName?.trim() ?? ""} ${user.lastName ?? ""}`
          );
          const custodianName = wrapNameForNote(
            primaryCustody
              ? resolveTeamMemberName(primaryCustody.custodian)
              : "Unknown Custodian"
          );
          return {
            content: `${actorName} has released ${custodianName}'s custody over ${wrapNameForNote(
              asset.title
            )}`,
            type: "UPDATE",
            userId,
            assetId: asset.id,
          };
        }),
      });

      await recordEvents(
        assets.map((asset) => {
          const primaryCustody = getPrimaryCustody(asset.custody);
          return {
            organizationId,
            actorUserId: userId,
            action: "CUSTODY_RELEASED",
            entityType: "ASSET",
            entityId: asset.id,
            assetId: asset.id,
            teamMemberId: primaryCustody?.custodian?.id,
          };
        }),
        tx
      );
    });

    return { success: true, skippedQuantityTracked };
  } catch (cause) {
    const message =
      cause instanceof ShelfError
        ? cause.message
        : "Something went wrong while bulk checking in assSets.";

    throw new ShelfError({
      cause,
      message,
      additionalData: { assetIds, userId },
      label,
    });
  }
}

export async function bulkUpdateAssetLocation({
  userId,
  assetIds,
  organizationId,
  newLocationId,
  currentSearchParams,
  settings,
  lastAuditDateAccess,
  bookableScope,
  timeZone = "UTC",
}: {
  userId: User["id"];
  assetIds: Asset["id"][];
  organizationId: Asset["organizationId"];
  newLocationId?: Location["id"] | null;
  currentSearchParams?: string | null;
  settings: AssetIndexSettings;
  lastAuditDateAccess: LastAuditDateAccess;
  bookableScope: BookableListScope | null;
  timeZone?: string;
}) {
  try {
    const resolvedIds = await resolveAssetIdsForBulkOperation({
      assetIds,
      organizationId,
      currentSearchParams,
      settings,
      allowedTeamMemberIds: "all",
      custodySearchScope: "all",
      timeZone,
      lastAuditDateAccess,
      bookableScope,
    });

    await assertAssetsAreNotArchived({
      assetIds: resolvedIds,
      organizationId,
      actorUserId: userId,
    });

    const [assets, user] = await Promise.all([
      assetDb.findMany({
        where: {
          id: { in: resolvedIds },
          organizationId,
          archivedAt: null,
        },
        select: {
          id: true,
          title: true,
          type: true,
          quantity: true,
          assetLocations: {
            select: {
              locationId: true,
              location: { select: { id: true, name: true } },
            },
          },
          assetKits: { select: { kit: { select: { id: true, name: true } } } },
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

    const nonQtyTracked = assets.filter(
      (a) => a.type !== AssetType.QUANTITY_TRACKED
    );
    const skippedQuantityTracked = assets.length - nonQtyTracked.length;
    if (nonQtyTracked.length === 0 && skippedQuantityTracked > 0) {
      throw new ShelfError({
        cause: null,
        message:
          "All selected assets are quantity-tracked. Quantity-tracked assets must have their placements managed individually with a per-location quantity.",
        additionalData: {
          userId,
          organizationId,
          skippedQuantityTracked,
        },
        label: "Assets",
        status: 400,
        shouldBeCaptured: false,
      });
    }

    const assetsInKits = nonQtyTracked.filter(
      (asset) => asset.assetKits?.[0]?.kit
    );
    if (assetsInKits.length > 0) {
      const kitNames = Array.from(
        new Set(assetsInKits.map((asset) => asset.assetKits?.[0]?.kit?.name))
      ).join(", ");
      throw new ShelfError({
        cause: null,
        message: `Cannot update location for assets that belong to kits: ${kitNames}. Update the kit locations instead.`,
        additionalData: {
          assetIds: assetsInKits.map((asset) => asset.id),
          kitNames,
          userId,
          organizationId,
        },
        label: "Assets",
        status: 400,
        shouldBeCaptured: false,
      });
    }

    let newLocation: Awaited<ReturnType<typeof db.location.findFirst>> = null;
    if (newLocationId) {
      await assertLocationBelongsToOrg({
        locationId: newLocationId,
        organizationId,
      });
      newLocation = await db.location.findFirst({
        where: { id: newLocationId, organizationId },
      });
    }

    const assetsToUpdate = nonQtyTracked.filter(
      (a) => getPrimaryLocation(a)?.id !== newLocation?.id
    );

    await db.$transaction(async (tx) => {
      await lockAssetsForArchiveGuard(tx, resolvedIds, organizationId);
      await assertAssetsAreNotArchived(
        { assetIds: resolvedIds, organizationId, actorUserId: userId },
        tx
      );
      if (assetsToUpdate.length > 0) {
        await tx.assetLocation.deleteMany({
          where: {
            assetId: { in: assetsToUpdate.map((a) => a.id) },
            assetKitId: null,
          },
        });
        if (newLocation) {
          await tx.assetLocation.createMany({
            data: assetsToUpdate.map((asset) => ({
              assetId: asset.id,
              locationId: newLocation.id,
              organizationId,
              quantity:
                asset.type === AssetType.QUANTITY_TRACKED && asset.quantity
                  ? asset.quantity
                  : 1,
            })),
          });
        }

        await tx.note.createMany({
          data: assetsToUpdate.map((asset) => {
            const isRemoving = !newLocationId;

            const content = getLocationUpdateNoteContent({
              currentLocation: getPrimaryLocation(asset),
              newLocation,
              userId,
              firstName: user?.firstName ?? "",
              lastName: user?.lastName ?? "",
              displayName: user?.displayName,
              isRemoving,
            });

            return {
              content,
              type: "UPDATE",
              userId,
              assetId: asset.id,
            };
          }),
        });

        await recordEvents(
          assetsToUpdate.map((asset) => ({
            organizationId,
            actorUserId: userId,
            action: "ASSET_LOCATION_CHANGED",
            entityType: "ASSET",
            entityId: asset.id,
            assetId: asset.id,
            locationId: newLocation?.id ?? undefined,
            field: "locationId",
            fromValue: getPrimaryLocation(asset)?.id ?? null,
            toValue: newLocation?.id ?? null,
          })),
          tx
        );
      }
    });

    await createAssetLocationMoveNotes({
      moves: assetsToUpdate.map((asset) => ({
        asset,
        from: getPrimaryLocation(asset),
        to: newLocation,
      })),
      actor: { ...user, id: userId },
    });

    return true;
  } catch (cause) {
    const isShelfError = isLikeShelfError(cause);

    throw new ShelfError({
      cause,
      message: isShelfError
        ? cause.message
        : "Something went wrong while bulk updating location.",
      additionalData: { userId, assetIds, newLocationId },
      label,
    });
  }
}

export async function bulkUpdateAssetMinQuantity({
  userId,
  assetIds,
  organizationId,
  minQuantity,
  currentSearchParams,
  settings,
  lastAuditDateAccess,
  bookableScope,
  timeZone = "UTC",
}: {
  userId: string;
  assetIds: Asset["id"][];
  organizationId: Asset["organizationId"];
  minQuantity: number | null;
  currentSearchParams?: string | null;
  settings: AssetIndexSettings;
  lastAuditDateAccess: LastAuditDateAccess;
  bookableScope: BookableListScope | null;
  timeZone?: string;
}) {
  try {
    const resolvedIds = await resolveAssetIdsForBulkOperation({
      assetIds,
      organizationId,
      currentSearchParams,
      settings,
      allowedTeamMemberIds: "all",
      custodySearchScope: "all",
      lastAuditDateAccess,
      bookableScope,
      timeZone,
    });

    if (resolvedIds.length === 0) {
      return 0;
    }

    await assertAssetsAreNotArchived({
      assetIds: resolvedIds,
      organizationId,
      actorUserId: userId,
    });

    const assetsBeforeUpdate = await assetDb.findMany({
      where: {
        id: { in: resolvedIds },
        organizationId,
        archivedAt: null,
        type: AssetType.QUANTITY_TRACKED,
      },
      select: { id: true, minQuantity: true },
    });

    const assetsThatChange = assetsBeforeUpdate.filter(
      (asset) => (asset.minQuantity ?? null) !== minQuantity
    );

    if (assetsThatChange.length === 0) {
      return 0;
    }

    await db.$transaction(async (tx) => {
      await tx.asset.updateMany({
        where: { id: { in: assetsThatChange.map((a) => a.id) } },
        data: { minQuantity },
      });

      await recordEvents(
        assetsThatChange.map((asset) => ({
          organizationId,
          actorUserId: userId,
          action: "ASSET_MIN_QUANTITY_CHANGED" as const,
          entityType: "ASSET" as const,
          entityId: asset.id,
          assetId: asset.id,
          field: "minQuantity",
          fromValue: asset.minQuantity ?? null,
          toValue: minQuantity,
        })),
        tx
      );
    });

    await syncLowStockMarkers({
      assetIds: assetsThatChange.map((asset) => asset.id),
      organizationId,
    });

    return assetsThatChange.length;
  } catch (cause) {
    if (isLikeShelfError(cause)) throw cause;
    throw new ShelfError({
      cause,
      message: "Something went wrong while bulk updating the min quantity.",
      additionalData: { userId, assetIds, organizationId },
      label,
    });
  }
}

export async function bulkUpdateAssetCategory({
  userId,
  assetIds,
  organizationId,
  categoryId,
  currentSearchParams,
  settings,
  lastAuditDateAccess,
  bookableScope,
  timeZone = "UTC",
}: {
  userId: string;
  assetIds: Asset["id"][];
  organizationId: Asset["organizationId"];
  categoryId: Asset["categoryId"];
  currentSearchParams?: string | null;
  settings: AssetIndexSettings;
  lastAuditDateAccess: LastAuditDateAccess;
  bookableScope: BookableListScope | null;
  timeZone?: string;
}) {
  try {
    const resolvedIds = await resolveAssetIdsForBulkOperation({
      assetIds,
      organizationId,
      currentSearchParams,
      settings,
      allowedTeamMemberIds: "all",
      custodySearchScope: "all",
      timeZone,
      lastAuditDateAccess,
      bookableScope,
    });

    if (resolvedIds.length === 0) {
      return true;
    }

    await assertAssetsAreNotArchived({
      assetIds: resolvedIds,
      organizationId,
      actorUserId: userId,
    });

    const newCategoryId = categoryId || null;
    const assetsBeforeUpdate = await assetDb.findMany({
      where: {
        id: { in: resolvedIds },
        organizationId,
        archivedAt: null,
      },
      select: {
        id: true,
        category: { select: { id: true, name: true, color: true } },
      },
    });

    const assetsThatChange = assetsBeforeUpdate.filter(
      (asset) => (asset.category?.id ?? null) !== newCategoryId
    );

    if (assetsThatChange.length === 0) {
      return true;
    }

    const newCategory = newCategoryId
      ? await db.category.findFirst({
          where: { id: newCategoryId, organizationId },
          select: { id: true, name: true, color: true },
        })
      : null;

    if (newCategoryId && !newCategory) {
      throw new ShelfError({
        cause: null,
        title: "Category not found",
        message:
          "The category you are trying to use does not exist or you do not have permission to access it.",
        additionalData: { categoryId: newCategoryId, organizationId, userId },
        label,
        status: 404,
        shouldBeCaptured: false,
      });
    }

    await db.$transaction(async (tx) => {
      await lockAssetsForArchiveGuard(tx, resolvedIds, organizationId);
      await assertAssetsAreNotArchived(
        { assetIds: resolvedIds, organizationId, actorUserId: userId },
        tx
      );
      await tx.asset.updateMany({
        where: { id: { in: assetsThatChange.map((a) => a.id) } },
        data: { categoryId: newCategoryId },
      });

      await recordEvents(
        assetsThatChange.map((asset) => ({
          organizationId,
          actorUserId: userId,
          action: "ASSET_CATEGORY_CHANGED" as const,
          entityType: "ASSET" as const,
          entityId: asset.id,
          assetId: asset.id,
          field: "categoryId",
          fromValue: asset.category?.id ?? null,
          toValue: newCategoryId,
        })),
        tx
      );
    });

    const loadUserForNotes = createLoadUserForNotes(userId);
    await Promise.all(
      assetsThatChange.map((asset) =>
        createAssetCategoryChangeNote({
          assetId: asset.id,
          userId,
          organizationId,
          previousCategory: asset.category,
          newCategory,
          loadUserForNotes,
        })
      )
    );

    return true;
  } catch (cause) {
    rethrowIfClientError(cause);
    throw new ShelfError({
      cause,
      message: "Something went wrong while bulk updating category.",
      additionalData: { userId, assetIds, organizationId, categoryId },
      label,
    });
  }
}

export type BulkUpdateAssetModelResult = {
  linked: boolean;
  resolved: number;
  updated: number;
  moved: number;
  skippedQuantityTracked: number;
  modelName: string | null;
  filled: number;
};

export async function bulkUpdateAssetModel({
  userId,
  assetIds,
  organizationId,
  assetModelId,
  currentSearchParams,
  settings,
  lastAuditDateAccess,
  locale,
  currency,
  bookableScope,
}: {
  userId: string;
  assetIds: Asset["id"][];
  organizationId: Asset["organizationId"];
  assetModelId: Asset["assetModelId"];
  locale: string;
  currency: Currency;
  currentSearchParams?: string | null;
  settings: AssetIndexSettings;
  lastAuditDateAccess: LastAuditDateAccess;
  bookableScope: BookableListScope | null;
}): Promise<BulkUpdateAssetModelResult> {
  try {
    const resolvedIds = await resolveAssetIdsForBulkOperation({
      assetIds,
      organizationId,
      currentSearchParams,
      settings,
      allowedTeamMemberIds: "all",
      custodySearchScope: "all",
      lastAuditDateAccess,
      bookableScope,
    });

    await assertAssetsAreNotArchived({
      assetIds: resolvedIds,
      organizationId,
      actorUserId: userId,
    });

    const newAssetModelId = assetModelId || null;
    const linked = newAssetModelId !== null;

    if (resolvedIds.length === 0) {
      return {
        linked,
        resolved: 0,
        updated: 0,
        moved: 0,
        skippedQuantityTracked: 0,
        modelName: null,
        filled: 0,
      };
    }

    let modelName: string | null = null;
    if (newAssetModelId) {
      const model = await assertAssetModelBelongsToOrg({
        assetModelId: newAssetModelId,
        organizationId,
      });
      modelName = model.name;
    }

    const assetsBeforeUpdate = await assetDb.findMany({
      where: { id: { in: resolvedIds }, organizationId, archivedAt: null },
      select: {
        id: true,
        type: true,
        assetModelId: true,
        assetModel: { select: { id: true, name: true } },
      },
    });

    const individuals = assetsBeforeUpdate.filter(
      (asset) => asset.type !== AssetType.QUANTITY_TRACKED
    );
    const skippedQuantityTracked =
      assetsBeforeUpdate.length - individuals.length;

    if (linked && individuals.length === 0 && skippedQuantityTracked > 0) {
      throw new ShelfError({
        cause: null,
        title: "Asset model not allowed",
        message:
          "All selected assets are quantity-tracked. Asset models can only be linked to individually tracked assets.",
        additionalData: { organizationId, userId, assetModelId },
        label,
        status: 400,
        shouldBeCaptured: false,
      });
    }

    const assetsThatChange = individuals.filter(
      (asset) => asset.assetModelId !== newAssetModelId
    );

    let moved = newAssetModelId
      ? assetsThatChange.filter((asset) => asset.assetModelId !== null).length
      : 0;

    let updated = assetsThatChange.length;

    let filled = 0;

    if (assetsThatChange.length > 0) {
      const loadUserForNotes = createLoadUserForNotes(userId);
      const userLink = await resolveUserLink({ userId, loadUserForNotes });
      const newModel = newAssetModelId
        ?
          { id: newAssetModelId, name: modelName ?? "" }
        : null;

      await db.$transaction(
        async (tx) => {
          await lockAssetsForArchiveGuard(tx, resolvedIds, organizationId);
          await assertAssetsAreNotArchived(
            { assetIds: resolvedIds, organizationId, actorUserId: userId },
            tx
          );
          const current = await tx.asset.findMany({
            where: {
              id: { in: assetsThatChange.map((asset) => asset.id) },
              organizationId,
              archivedAt: null,
            },
            select: {
              id: true,
              type: true,
              assetModelId: true,
              assetModel: { select: { id: true, name: true } },
            },
          });
          const changing = current.filter(
            (asset) =>
              asset.type !== AssetType.QUANTITY_TRACKED &&
              asset.assetModelId !== newAssetModelId
          );
          updated = changing.length;
          moved = newAssetModelId
            ? changing.filter((asset) => asset.assetModelId !== null).length
            : 0;
          if (changing.length === 0) {
            return;
          }

          await tx.asset.updateMany({
            where: {
              id: { in: changing.map((asset) => asset.id) },
              organizationId,
            },
            data: { assetModelId: newAssetModelId },
          });

          await recordEvents(
            changing.map((asset) => ({
              organizationId,
              actorUserId: userId,
              action: "ASSET_MODEL_CHANGED" as const,
              entityType: "ASSET" as const,
              entityId: asset.id,
              assetId: asset.id,
              field: "assetModelId",
              fromValue: asset.assetModelId ?? null,
              toValue: newAssetModelId,
            })),
            tx
          );

          const byPreviousModel = new Map<string, typeof changing>();
          for (const asset of changing) {
            const key = asset.assetModel?.id ?? "";
            const group = byPreviousModel.get(key);
            if (group) {
              group.push(asset);
            } else {
              byPreviousModel.set(key, [asset]);
            }
          }
          for (const group of byPreviousModel.values()) {
            const content = buildAssetModelChangeNote({
              userLink,
              previous: group[0].assetModel,
              next: newModel,
            });
            if (!content) continue;
            await createNotes(
              {
                content,
                type: "UPDATE",
                userId,
                assetIds: group.map((asset) => asset.id),
                organizationId,
              },
              tx
            );
          }

          const modelDefaults = newAssetModelId
            ? await getAssetModelDefaults(
                { assetModelId: newAssetModelId, organizationId },
                tx
              )
            : null;
          if (modelDefaults) {
            ({ assetsFilled: filled } = await applyAssetModelDefaultsToAssets(
              tx,
              {
                organizationId,
                userId,
                userLink,
                model: modelDefaults,
                assetIds: changing.map((asset) => asset.id),
                currency,
                locale,
              }
            ));
          }
        },
        { timeout: 15000 }
      );
    }

    return {
      linked,
      resolved: assetsBeforeUpdate.length,
      updated,
      moved,
      skippedQuantityTracked: linked ? skippedQuantityTracked : 0,
      modelName,
      filled,
    };
  } catch (cause) {
    if (isLikeShelfError(cause)) {
      throw cause;
    }

    throw new ShelfError({
      cause,
      message: "Something went wrong while bulk updating the asset model.",
      additionalData: { userId, assetIds, organizationId, assetModelId },
      label,
    });
  }
}

export async function bulkAssignAssetTags({
  userId,
  assetIds,
  organizationId,
  tagsIds,
  currentSearchParams,
  remove,
  settings,
  lastAuditDateAccess,
  bookableScope,
  timeZone = "UTC",
}: {
  userId: string;
  assetIds: Asset["id"][];
  organizationId: Asset["organizationId"];
  tagsIds: string[];
  currentSearchParams?: string | null;
  remove: boolean;
  settings: AssetIndexSettings;
  lastAuditDateAccess: LastAuditDateAccess;
  bookableScope: BookableListScope | null;
  timeZone?: string;
}) {
  try {
    const resolvedIds = await resolveAssetIdsForBulkOperation({
      assetIds,
      organizationId,
      currentSearchParams,
      settings,
      allowedTeamMemberIds: "all",
      custodySearchScope: "all",
      timeZone,
      lastAuditDateAccess,
      bookableScope,
    });

    if (resolvedIds.length === 0) {
      return true;
    }

    await assertAssetsAreNotArchived({
      assetIds: resolvedIds,
      organizationId,
      actorUserId: userId,
    });

    if (tagsIds.length > 0) {
      const orgTags = await db.tag.findMany({
        where: { id: { in: tagsIds }, organizationId },
        select: { id: true },
      });
      if (orgTags.length !== new Set(tagsIds).size) {
        throw new ShelfError({
          cause: null,
          title: "Tag not found",
          message:
            "One or more selected tags do not exist or you do not have permission to access them.",
          additionalData: { tagsIds, organizationId, userId },
          label,
          status: 404,
          shouldBeCaptured: false,
        });
      }
    }

    const loadUserForNotes = createLoadUserForNotes(userId);

    const previousTagsByAssetId = await assetDb
      .findMany({
        where: {
          id: { in: resolvedIds },
          organizationId,
          archivedAt: null,
        },
        select: {
          id: true,
          tags: {
            select: {
              id: true,
              name: true,
            },
          },
        },
      })
      .then((assets) =>
        assets.reduce<Map<string, TagSummary[]>>((acc, asset) => {
          acc.set(asset.id, asset.tags);
          return acc;
        }, new Map())
      );

    const updatedAssets = await db.$transaction(
      async (tx) => {
        await lockAssetsForArchiveGuard(tx, resolvedIds, organizationId);
        await assertAssetsAreNotArchived(
          { assetIds: resolvedIds, organizationId, actorUserId: userId },
          tx
        );
        const results = await Promise.all(
          resolvedIds.map((id) =>
            tx.asset.update({
              where: { id, organizationId },
              data: {
                tags: {
                  [remove ? "disconnect" : "connect"]: tagsIds.map((tagId) => ({
                    id: tagId,
                  })),
                },
              },
              include: {
                tags: { select: { id: true, name: true } },
              },
            })
          )
        );

        const tagChangeEvents: Parameters<typeof recordEvents>[0] = [];
        for (const asset of results) {
          const previousTags = previousTagsByAssetId.get(asset.id) ?? [];
          const previousTagIds = new Set(previousTags.map((t) => t.id));
          const currentTagIds = new Set(asset.tags.map((t) => t.id));
          const setsDiffer =
            previousTagIds.size !== currentTagIds.size ||
            [...previousTagIds].some((t) => !currentTagIds.has(t));
          if (setsDiffer) {
            tagChangeEvents.push({
              organizationId,
              actorUserId: userId,
              action: "ASSET_TAGS_CHANGED",
              entityType: "ASSET",
              entityId: asset.id,
              assetId: asset.id,
              field: "tags",
              fromValue: [...previousTagIds],
              toValue: [...currentTagIds],
            });
          }
        }
        if (tagChangeEvents.length > 0) {
          await recordEvents(tagChangeEvents, tx);
        }

        return results;
      },
      { timeout: 15000 }
    );

    await Promise.all(
      updatedAssets.map((asset) =>
        createTagChangeNoteIfNeeded({
          assetId: asset.id,
          organizationId,
          userId,
          previousTags: previousTagsByAssetId.get(asset.id) ?? [],
          currentTags: asset.tags,
          loadUserForNotes,
        })
      )
    );

    return true;
  } catch (cause) {
    const isShelfError = isLikeShelfError(cause);

    throw new ShelfError({
      cause,
      message: isShelfError
        ? cause.message
        : "Something went wrong while bulk updating tags.",
      additionalData: { userId, assetIds, organizationId, tagsIds },
      label,
    });
  }
}

export async function bulkMarkAvailability({
  userId,
  organizationId,
  assetIds,
  type,
  currentSearchParams,
  settings,
  lastAuditDateAccess,
  bookableScope,
  timeZone = "UTC",
}: {
  userId: User["id"];
  organizationId: Asset["organizationId"];
  assetIds: Asset["id"][];
  type: "available" | "unavailable";
  currentSearchParams?: string | null;
  settings: AssetIndexSettings;
  lastAuditDateAccess: LastAuditDateAccess;
  bookableScope: BookableListScope | null;
  timeZone?: string;
}) {
  try {
    const resolvedIds = await resolveAssetIdsForBulkOperation({
      assetIds,
      organizationId,
      currentSearchParams,
      settings,
      allowedTeamMemberIds: "all",
      custodySearchScope: "all",
      timeZone,
      lastAuditDateAccess,
      bookableScope,
    });

    await assertAssetsAreNotArchived({ assetIds: resolvedIds, organizationId });

    if (resolvedIds.length === 0) {
      return true;
    }

    const availableToBook = type === "available";

    const userLink = await resolveUserLink({
      userId,
      loadUserForNotes: createLoadUserForNotes(userId),
    });

    await db.$transaction(
      async (tx) => {
        await lockAssetsForArchiveGuard(tx, resolvedIds, organizationId);

        const assetsBeforeUpdate = await tx.asset.findMany({
          where: { id: { in: resolvedIds }, organizationId, archivedAt: null },
          select: { id: true, availableToBook: true },
        });

        const changingIds = assetsBeforeUpdate
          .filter((asset) => asset.availableToBook !== availableToBook)
          .map((asset) => asset.id);

        if (changingIds.length === 0) {
          return;
        }

        await tx.asset.updateMany({
          where: { id: { in: changingIds }, organizationId, archivedAt: null },
          data: { availableToBook },
        });

        await recordEvents(
          changingIds.map((assetId) =>
            buildAvailableToBookChangeEvent({
              organizationId,
              userId,
              assetId,
              availableToBook,
            })
          ),
          tx
        );

        await createNotes(
          {
            content: buildAvailableToBookChangeNote({
              userLink,
              availableToBook,
            }),
            type: "UPDATE",
            userId,
            assetIds: changingIds,
            organizationId,
          },
          tx
        );
      },
      { timeout: 15000 }
    );

    return true;
  } catch (cause) {
    rethrowIfClientError(cause);
    throw new ShelfError({
      cause,
      message: "Something went wrong while marking assets as available.",
      additionalData: { userId, assetIds, organizationId },
      label,
    });
  }
}

export async function relinkAssetQrCode({
  qrId,
  assetId,
  organizationId,
  userId,
}: {
  qrId: Qr["id"];
  userId: User["id"];
  assetId: Asset["id"];
  organizationId: Organization["id"];
}) {
  await assertAssetsAreNotArchived({
    assetIds: [assetId],
    organizationId,
    actorUserId: userId,
  });

  const [qr, user, asset] = await Promise.all([
    getQr({ id: qrId }),
    getUserByID(userId, {
      select: {
        id: true,
        firstName: true,
        lastName: true,
        displayName: true,
      } satisfies Prisma.UserSelect,
    }),
    assetDb.findFirst({
      where: { id: assetId, organizationId },
      select: { qrCodes: { select: { id: true } } },
    }),
  ]);

  if (!asset) {
    throw new ShelfError({
      cause: null,
      title: "Asset not found.",
      message:
        "The asset you are trying to link this code to does not exist in your workspace. Please reload and try again.",
      additionalData: { assetId, organizationId, qrId },
      label: "QR",
      status: 404,
      shouldBeCaptured: false,
    });
  }

  if (qr.organizationId && qr.organizationId !== organizationId) {
    throw new ShelfError({
      cause: null,
      title: "QR not valid.",
      message: "This QR code does not belong to your organization",
      label: "QR",
      status: 403,
      shouldBeCaptured: false,
    });
  }

  if (qr.kitId) {
    throw new ShelfError({
      cause: null,
      title: "QR already linked.",
      message:
        "You cannot link to this code because its already linked to another kit. Delete the other kit to free up the code and try again.",
      label: "QR",
      status: 403,
      shouldBeCaptured: false,
    });
  }

  if (qr.assetId && qr.assetId !== assetId) {
    throw new ShelfError({
      cause: null,
      title: "QR already linked.",
      message:
        "You cannot link to this code because its already linked to another asset. Delete the other asset to free up the code and try again.",
      label: "QR",
      status: 403,
      shouldBeCaptured: false,
    });
  }

  const oldQrCode = asset.qrCodes[0];

  await db.$transaction(async (tx) => {
    try {
      await tx.qr.update({
        where: {
          id: qr.id,
          organizationId: qr.organizationId,
          kitId: null,
          assetId: qr.assetId,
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
          additionalData: { qrId, assetId, organizationId },
          label: "QR",
          status: 403,
          shouldBeCaptured: false,
        });
      }
      throw updateCause;
    }

    await tx.asset.update({
      where: { id: assetId, organizationId },
      data: {
        qrCodes: {
          set: [],
          connect: { id: qr.id },
        },
      },
    });

    await createNote(
      {
        assetId,
        userId,
        organizationId,
        type: "UPDATE",
        content: `${wrapUserLinkForNote({
          ...user,
          id: userId,
        })} changed QR code ${
          oldQrCode ? `from **${oldQrCode.id}**` : ""
        } to **${qrId}**.`,
      },
      tx
    );
  });
}

export async function getUserAssetsTabLoaderData({
  userId,
  viewerId,
  canSeeAllCustody,
  request,
  organizationId,
  includeCreatedAssets = false,
}: {
  userId: User["id"];
  viewerId: User["id"];
  canSeeAllCustody: boolean;
  request: Request;
  organizationId: Organization["id"];
  /** Include assets created by the subject, not only their custody. */
  includeCreatedAssets?: boolean;
}) {
  try {
    const { filters } = await getFiltersFromRequest(
      request,
      organizationId,
      { name: "assetFilter_v2", path: "/" }
    );

    const filtersSearchParams = new URLSearchParams(filters);
    filtersSearchParams.set("teamMember", userId);

    const {
      search,
      totalAssets,
      perPage,
      page,
      categories,
      tags,
      assets,
      totalPages,
      cookie,
      totalCategories,
      totalTags,
      locations,
      totalLocations,
    } = await getPaginatedAndFilterableAssets({
      request,
      organizationId,
      canSeeAllCustody,
      userId: viewerId,
      custodySearchScope: custodySearchScopeFor({
        canSeeAllCustody,
        userId: viewerId,
      }),
      filters: filtersSearchParams.toString(),
      includeCreatedByForTeamMemberIds: includeCreatedAssets,
    });

    const modelName = {
      singular: "台设备",
      plural: "台设备",
    };

    const userPrefsCookie = await userPrefs.serialize(cookie);
    const headers = [setCookie(userPrefsCookie)];

    return {
      search,
      totalItems: totalAssets,
      perPage,
      page,
      categories,
      tags,
      items: assets,
      totalPages,
      cookie,
      totalCategories,
      totalTags,
      locations,
      totalLocations,
      modelName,
      headers,
    };
  } catch (cause) {
    throw new ShelfError({
      cause,
      label,
      message: "Something went wrong while fetching assets",
    });
  }
}

export async function getEntitiesWithSelectedValues({
  organizationId,
  allSelectedEntries,
  selectedTagIds = [],
  selectedCategoryIds = [],
  selectedLocationIds = [],
  selectedAssetModelIds = [],
}: {
  organizationId: Organization["id"];
  allSelectedEntries: AllowedModelNames[];
  selectedTagIds: Array<Tag["id"]>;
  selectedCategoryIds: Array<Category["id"]>;
  selectedLocationIds: Array<Location["id"]>;
  selectedAssetModelIds?: string[];
}) {
  const [
    categoryExcludedSelected,
    selectedCategories,
    totalCategories,

    tagsExcludedSelected,
    selectedTags,
    totalTags,

    locationExcludedSelected,
    selectedLocations,
    totalLocations,

    assetModelExcludedSelected,
    selectedAssetModels,
    totalAssetModels,
  ] = await Promise.all([
    db.category.findMany({
      where: { organizationId, id: { notIn: selectedCategoryIds } },
      take: allSelectedEntries.includes("category") ? undefined : 12,
    }),
    selectedCategoryIds.length > 0
      ? db.category.findMany({
          where: { organizationId, id: { in: selectedCategoryIds } },
        })
      : Promise.resolve([]),
    db.category.count({ where: { organizationId } }),
    db.tag.findMany({
      where: {
        organizationId,
        id: { notIn: selectedTagIds },
        OR: [
          { useFor: { isEmpty: true } },
          { useFor: { has: TagUseFor.ASSET } },
        ],
      },
      take: allSelectedEntries.includes("tag") ? undefined : 12,
      orderBy: { name: "asc" },
    }),
    selectedTagIds.length > 0
      ? db.tag.findMany({
          where: {
            organizationId,
            id: { in: selectedTagIds },
            OR: [
              { useFor: { isEmpty: true } },
              { useFor: { has: TagUseFor.ASSET } },
            ],
          },
          orderBy: { name: "asc" },
        })
      : Promise.resolve([]),
    db.tag.count({
      where: {
        organizationId,
        OR: [
          { useFor: { isEmpty: true } },
          { useFor: { has: TagUseFor.ASSET } },
        ],
      },
    }),
    db.location.findMany({
      where: { organizationId, id: { notIn: selectedLocationIds } },
      take: allSelectedEntries.includes("location") ? undefined : 12,
    }),
    selectedLocationIds.length > 0
      ? db.location.findMany({
          where: { organizationId, id: { in: selectedLocationIds } },
        })
      : Promise.resolve([]),
    db.location.count({ where: { organizationId } }),
    db.assetModel.findMany({
      where: { organizationId, id: { notIn: selectedAssetModelIds } },
      take: allSelectedEntries.includes("assetModel") ? undefined : 12,
      orderBy: { updatedAt: "desc" },
    }),
    db.assetModel.findMany({
      where: { organizationId, id: { in: selectedAssetModelIds } },
    }),
    db.assetModel.count({ where: { organizationId } }),
  ]);

  return {
    categories: [...selectedCategories, ...categoryExcludedSelected],
    totalCategories,
    tags: [...selectedTags, ...tagsExcludedSelected],
    totalTags,
    locations: [...selectedLocations, ...locationExcludedSelected],
    totalLocations,
    assetModels: [...selectedAssetModels, ...assetModelExcludedSelected],
    totalAssetModels,
  };
}

export function parseAssetValuation(raw: string | null): number | null {
  if (!raw || raw.trim() === "") return null;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    throw new ShelfError({
      cause: null,
      message: "Value must be a valid number",
      label: "Assets",
      shouldBeCaptured: false,
      status: 400,
    });
  }
  return parsed;
}

export async function getActiveCustomFieldsForAsset({
  id,
  organizationId,
}: {
  id: string;
  organizationId: string;
}) {
  const asset = await assetDb.findUnique({
    where: { id, organizationId },
    select: { categoryId: true },
  });

  if (!asset) {
    throw new ShelfError({
      cause: null,
      message: "Asset not found",
      label: "Assets",
      status: 404,
      shouldBeCaptured: false,
      additionalData: { id, organizationId },
    });
  }

  return getActiveCustomFields({
    organizationId,
    category: asset.categoryId,
  });
}

export async function getCategoriesForCreateAndEdit({
  organizationId,
  request,
  defaultCategory,
}: {
  organizationId: Organization["id"];
  request: Request;
  defaultCategory?: string | string[] | null;
}) {
  const searchParams = getCurrentSearchParams(request);
  const categorySelected =
    searchParams.get("category") ?? defaultCategory ?? "";
  const getAllEntries = searchParams.getAll("getAll") as AllowedModelNames[];

  try {
    const [categoryExcludedSelected, selectedCategories, totalCategories] =
      await Promise.all([
        db.category.findMany({
          where: {
            organizationId,
            id: Array.isArray(categorySelected)
              ? { notIn: categorySelected }
              : { not: categorySelected },
          },
          take: getAllEntries.includes("category") ? undefined : 12,
        }),
        db.category.findMany({
          where: {
            organizationId,
            id: Array.isArray(categorySelected)
              ? { in: categorySelected }
              : categorySelected,
          },
        }),
        db.category.count({ where: { organizationId } }),
      ]);

    return {
      categories: [...selectedCategories, ...categoryExcludedSelected],
      totalCategories,
    };
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: "Something went wrong while fetching categories",
      additionalData: { organizationId, categorySelected },
      label,
    });
  }
}

export async function getLocationsForCreateAndEdit({
  organizationId,
  request,
  defaultLocation,
}: {
  organizationId: Organization["id"];
  request: Request;
  defaultLocation?: string | null;
}) {
  try {
    const searchParams = getCurrentSearchParams(request);
    const locationSelected =
      searchParams.get("location") ?? defaultLocation ?? "";
    const getAllEntries = searchParams.getAll("getAll") as AllowedModelNames[];

    const [locationExcludedSelected, selectedLocation, totalLocations] =
      await Promise.all([
        db.location.findMany({
          where: { organizationId, id: { not: locationSelected } },
          take: getAllEntries.includes("location") ? undefined : 12,
        }),
        db.location.findMany({
          where: { organizationId, id: locationSelected },
        }),
        db.location.count({ where: { organizationId } }),
      ]);

    return {
      locations: [...selectedLocation, ...locationExcludedSelected],
      totalLocations,
    };
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: "Something went wrong while fetching tags",
      additionalData: { organizationId, defaultLocation },
      label,
    });
  }
}

type CheckOutQuantityArgs = {
  assetId: string;
  teamMemberId: string;
  quantity: number;
  userId: string;
  organizationId: string;
  custodyAssign: RoleAccess["custody"]["assign"];
  note?: string;
  locationId?: string | null;
};

export type CustodySourceOutcome = {
  locationId: string | null;
  explicit: boolean;
  locationName: string | null;
  multiSource: boolean;
};

export async function checkOutQuantity({
  assetId,
  teamMemberId,
  quantity,
  userId,
  organizationId,
  custodyAssign,
  note,
  locationId,
}: CheckOutQuantityArgs): Promise<{
  asset: Asset;
  source: CustodySourceOutcome;
}> {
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
          message:
            "Only quantity-tracked assets support quantity custody operations.",
          label,
          status: 400,
          additionalData: { assetId, assetType: asset.type },
        });
      }

      const custodianTeamMember = await tx.teamMember.findFirst({
        where: { id: teamMemberId, organizationId },
        select: { user: { select: { id: true } } },
      });

      if (!custodianTeamMember) {
        throw new ShelfError({
          cause: null,
          message: "The selected custodian does not belong to this workspace.",
          label,
          status: 403,
          additionalData: { teamMemberId, organizationId },
          shouldBeCaptured: false,
        });
      }

      if (custodyAssign === "self" && custodianTeamMember.user?.id !== userId) {
        throw new ShelfError({
          cause: null,
          title: "Action not allowed",
          message: "Self service users can only assign custody to themselves.",
          label,
          status: 403,
          additionalData: { userId, teamMemberId },
          shouldBeCaptured: false,
        });
      }

      const totalQuantity = asset.quantity ?? 0;
      const { inCustody, inKits, checkedOut, available } =
        await computeCustodyAvailability(tx, {
          assetId,
          organizationId,
          totalQuantity,
        });

      if (quantity > available) {
        throw new ShelfError({
          cause: null,
          message: `Cannot check out ${quantity} units. Only ${available} units are available (${inCustody} in custody, ${inKits} allocated to kits, ${checkedOut} checked out on active bookings).`,
          label,
          status: 400,
          additionalData: {
            assetId,
            quantity,
            available,
            inCustody,
            inKits,
            checkedOut,
          },
        });
      }

      const sources = await loadCustodySources(tx, {
        assetId,
        total: totalQuantity,
      });
      const source = resolveCustodySource({
        submitted: locationId,
        state: sources.state,
      });
      const multiSource = hasMultipleSources(sources.state);
      let sourceName: string | null = null;

      if (source.locationId !== null) {
        const placement = await tx.assetLocation.findFirst({
          where: {
            assetId,
            locationId: source.locationId,
            assetKitId: null,
            organizationId,
          },
          select: { location: { select: { name: true } } },
        });

        if (!placement) {
          throw new ShelfError({
            cause: null,
            title: "Location not found",
            message:
              "The selected location has no units of this asset. Choose one of the locations it is placed at.",
            label,
            status: 400,
            additionalData: { assetId, locationId: source.locationId },
            shouldBeCaptured: false,
          });
        }

        sourceName = placement.location.name;
      } else if (source.explicit && unplacedUnits(sources.state) <= 0) {
        throw new ShelfError({
          cause: null,
          message:
            "This asset has no unplaced units. Choose one of the locations it is placed at.",
          label,
          status: 400,
          additionalData: { assetId },
          shouldBeCaptured: false,
        });
      }

      if (source.explicit) {
        const left = unitsLeftAtSource(sources.state, source.locationId);
        if (quantity > left) {
          const placedCount =
            formatUnitCount(
              asset,
              placedAtSource(sources.state, source.locationId)
            ) ?? "0 units";
          throw new ShelfError({
            cause: null,
            ...sourceShortfall({
              sourceName,
              placedCount,
              inCustody: custodyFromSource(sources.state, source.locationId),
              onBooking: bookedOutFromSource(sources.state, source.locationId),
            }),
            label,
            status: 400,
            additionalData: {
              assetId,
              locationId: source.locationId,
              quantity,
              left,
            },
            shouldBeCaptured: false,
          });
        }
      }

      const existingOperatorCustody = await tx.custody.findFirst({
        where: {
          assetId,
          teamMemberId,
          kitCustodyId: null,
          locationId: source.locationId,
          sourceUnknown: source.sourceUnknown,
        },
        select: { id: true },
      });
      if (existingOperatorCustody) {
        await tx.custody.update({
          where: { id: existingOperatorCustody.id },
          data: { quantity: { increment: quantity } },
        });
      } else {
        await tx.custody.create({
          data: {
            assetId,
            teamMemberId,
            quantity,
            locationId: source.locationId,
            sourceUnknown: source.sourceUnknown,
          },
        });
      }

      await tx.asset.updateMany({
        where: {
          id: assetId,
          organizationId,
          status: { not: AssetStatus.CHECKED_OUT },
        },
        data: { status: AssetStatus.IN_CUSTODY },
      });

      await createConsumptionLog({
        assetId,
        category: "CHECKOUT",
        quantity,
        userId,
        custodianId: teamMemberId,
        locationId: source.locationId,
        note,
        tx,
      });

      await recordEvent(
        {
          organizationId,
          actorUserId: userId,
          action: "CUSTODY_ASSIGNED",
          entityType: "ASSET",
          entityId: assetId,
          assetId,
          teamMemberId,
          targetUserId: custodianTeamMember.user?.id ?? undefined,
          locationId: source.locationId ?? undefined,
          meta: { quantity, viaQuantity: true },
        },
        tx
      );

      const refreshed = await tx.asset.findUniqueOrThrow({
        where: { id: assetId },
      });

      return {
        asset: refreshed,
        source: {
          locationId: source.locationId,
          explicit: source.explicit,
          locationName: sourceName,
          multiSource,
        },
      };
    });

    if (result.source.multiSource && result.source.locationId) {
      await createCustodySourceLocationNote({
        userId,
        asset: result.asset,
        locationId: result.source.locationId,
        locationName: result.source.locationName,
        quantity,
        verb: "assigned",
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
        "Something went wrong while checking out quantity. Please try again or contact support.",
      additionalData: { assetId, teamMemberId, quantity, organizationId },
      label,
    });
  }
}

export type ReleaseSourceLine = {
  locationId: string | null;
  quantity: number;
  consumed?: number;
};

type ReleaseQuantityArgs = {
  assetId: string;
  teamMemberId: string;
  quantity: number;
  userId: string;
  organizationId: string;
  custodyAssign: RoleAccess["custody"]["assign"];
  note?: string;
  consumed?: number;
  locationId?: string | null;
  sources?: ReleaseSourceLine[];
};

export type AppliedReleaseLine = {
  locationId: string | null;
  locationName: string | null;
  quantity: number;
  consumed: number;
  returned: number;
};

export async function releaseQuantity({
  assetId,
  teamMemberId,
  quantity,
  userId,
  organizationId,
  custodyAssign,
  note,
  consumed,
  locationId,
  sources: sourceLines,
}: ReleaseQuantityArgs) {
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
          message:
            "Only quantity-tracked assets support quantity custody operations.",
          label,
          status: 400,
          additionalData: { assetId, assetType: asset.type },
        });
      }

      if (custodyAssign === "self") {
        const holder = await tx.teamMember.findFirst({
          where: { id: teamMemberId, organizationId },
          select: { user: { select: { id: true } } },
        });

        if (holder?.user?.id !== userId) {
          throw new ShelfError({
            cause: null,
            title: "Action not allowed",
            message:
              "Self service users can only release custody they hold themselves.",
            label,
            status: 403,
            additionalData: { userId, teamMemberId, assetId },
            shouldBeCaptured: false,
          });
        }
      }

      const canConsume = releaseCategory(asset.consumptionType) === "CONSUME";

      const assertConsumedInRange = (lineConsumed: number, lineQty: number) => {
        if (
          !Number.isInteger(lineConsumed) ||
          lineConsumed < 0 ||
          lineConsumed > lineQty
        ) {
          throw new ShelfError({
            cause: null,
            message: `Cannot mark ${lineConsumed} of ${lineQty} unit(s) as consumed. The consumed amount must be a whole number between 0 and the quantity being released.`,
            label,
            status: 400,
            shouldBeCaptured: false,
            additionalData: { assetId, teamMemberId, quantity, consumed },
          });
        }
        if (lineConsumed > 0 && !canConsume) {
          throw new ShelfError({
            cause: null,
            message:
              "Only consumable (one-way) assets can be marked as consumed. This asset's units return to the available pool when released.",
            label,
            status: 400,
            shouldBeCaptured: false,
            additionalData: {
              assetId,
              consumptionType: asset.consumptionType,
            },
          });
        }
      };

      const sourceState = await loadCustodySources(tx, {
        assetId,
        total: asset.quantity ?? 0,
      });
      const holderRows = sourceState.rows.filter(
        (row) => row.teamMemberId === teamMemberId
      );

      if (holderRows.length === 0) {
        throw new ShelfError({
          cause: null,
          message: "No custody record found for this team member and asset.",
          label,
          status: 404,
          additionalData: { assetId, teamMemberId },
        });
      }

      const heldTotal = holderRows.reduce((sum, row) => sum + row.quantity, 0);
      const rowForSource = (submitted: string | null) => {
        const sourceId = isUnplacedSource(submitted)
          ? UNPLACED_SOURCE
          : submitted;
        const row = holderRows.find((r) => custodySourceKey(r) === sourceId);
        if (!row) {
          throw new ShelfError({
            cause: null,
            message:
              "This person holds no units of this asset from the selected location.",
            label,
            status: 404,
            additionalData: { assetId, teamMemberId, locationId: sourceId },
            shouldBeCaptured: false,
          });
        }
        return row;
      };
      const refuseOverRelease = (held: number) => {
        throw new ShelfError({
          cause: null,
          message: `Cannot release ${quantity} units. The custodian only holds ${held} units.`,
          label,
          status: 400,
          additionalData: {
            assetId,
            teamMemberId,
            quantity,
            custodied: held,
          },
        });
      };

      let lines: ReleaseLine[];

      if (sourceLines && sourceLines.length > 0) {
        const seen = new Set<string>();
        lines = sourceLines
          .filter((line) => line.quantity > 0)
          .map((line) => {
            const sourceId = isUnplacedSource(line.locationId)
              ? UNPLACED_SOURCE
              : line.locationId;
            if (seen.has(sourceId)) {
              throw new ShelfError({
                cause: null,
                message: "Each location can appear only once in a release.",
                label,
                status: 400,
                additionalData: { assetId, teamMemberId },
                shouldBeCaptured: false,
              });
            }
            seen.add(sourceId);
            const row = rowForSource(sourceId);
            if (
              !Number.isInteger(line.quantity) ||
              line.quantity > row.quantity
            ) {
              refuseOverRelease(row.quantity);
            }
            const lineConsumed =
              line.consumed ?? (canConsume ? line.quantity : 0);
            assertConsumedInRange(lineConsumed, line.quantity);
            return {
              rowId: row.id,
              locationId: row.locationId,
              quantity: line.quantity,
              consumed: lineConsumed,
            };
          });

        const linesTotal = lines.reduce((sum, line) => sum + line.quantity, 0);
        if (linesTotal !== quantity) {
          throw new ShelfError({
            cause: null,
            message:
              "The quantities per location do not add up to the quantity being released.",
            label,
            status: 400,
            additionalData: { assetId, teamMemberId, quantity, linesTotal },
            shouldBeCaptured: false,
          });
        }
      } else {
        const consumedUnits = consumed ?? (canConsume ? quantity : 0);
        assertConsumedInRange(consumedUnits, quantity);

        if (locationId !== undefined) {
          const row = rowForSource(locationId);
          if (quantity > row.quantity) refuseOverRelease(row.quantity);
          lines = [
            {
              rowId: row.id,
              locationId: row.locationId,
              quantity,
              consumed: consumedUnits,
            },
          ];
        } else {
          if (quantity > heldTotal) refuseOverRelease(heldTotal);
          lines = planDrainRelease({
            rows: holderRows,
            quantity,
            consumed: consumedUnits,
          });
        }
      }

      const consumedTotal = lines.reduce((sum, line) => sum + line.consumed, 0);
      const returnedTotal = quantity - consumedTotal;

      const stockBefore =
        consumedTotal > 0
          ? await readStockState(tx, { assetId, organizationId })
          : null;

      for (const line of lines) {
        const row = holderRows.find((r) => r.id === line.rowId);
        if (row && line.quantity === row.quantity) {
          await tx.custody.delete({ where: { id: line.rowId } });
        } else {
          await tx.custody.update({
            where: { id: line.rowId },
            data: { quantity: { decrement: line.quantity } },
          });
        }
      }

      const remainingCustodyCount = await tx.custody.count({
        where: { assetId },
      });
      if (remainingCustodyCount === 0) {
        await tx.asset.updateMany({
          where: {
            id: assetId,
            organizationId,
            status: { not: AssetStatus.CHECKED_OUT },
          },
          data: { status: AssetStatus.AVAILABLE },
        });
      }

      if (consumedTotal > 0) {
        const beforeQuantity = asset.quantity ?? 0;
        await tx.asset.update({
          where: { id: assetId },
          data: { quantity: { decrement: consumedTotal } },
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
            fromValue: beforeQuantity,
            toValue: beforeQuantity - consumedTotal,
          },
          tx
        );

        const reconcile = await reconcileManualPlacementsForStockDecrease({
          assetId,
          newTotal: beforeQuantity - consumedTotal,
          tx,
          sources: lines
            .filter(
              (line): line is ReleaseLine & { locationId: string } =>
                line.locationId !== null && line.consumed > 0
            )
            .map((line) => ({
              locationId: line.locationId,
              quantity: line.consumed,
            })),
        });

        reportAmbiguousPlacementReconcile({
          result: reconcile,
          context: "Consumed stock",
          additionalData: { assetId, organizationId },
        });
      }

      await recordStockChanges(tx, {
        organizationId,
        userId,
        changes: [
          {
            assetId,
            before: stockBefore,
            events: lines
              .filter((line) => line.consumed > 0)
              .map((line) => ({
                category: "CONSUME" as const,
                change: -line.consumed,
                locationId: line.locationId,
                custodianId: teamMemberId,
                note,
              })),
          },
        ],
      });
      for (const line of lines) {
        const lineReturned = line.quantity - line.consumed;
        if (lineReturned > 0) {
          await createConsumptionLog({
            assetId,
            category: "RETURN",
            quantity: lineReturned,
            userId,
            custodianId: teamMemberId,
            locationId: line.locationId,
            note,
            tx,
          });
        }
      }

      const custodianTeamMember = await tx.teamMember.findFirst({
        where: { id: teamMemberId, organizationId },
        select: { user: { select: { id: true } } },
      });
      for (const line of lines) {
        await recordEvent(
          {
            organizationId,
            actorUserId: userId,
            action: "CUSTODY_RELEASED",
            entityType: "ASSET",
            entityId: assetId,
            assetId,
            teamMemberId,
            targetUserId: custodianTeamMember?.user?.id ?? undefined,
            locationId: line.locationId ?? undefined,
            meta: {
              quantity: line.quantity,
              viaQuantity: true,
              consumed: line.consumed,
              returned: line.quantity - line.consumed,
            },
          },
          tx
        );
      }

      const lineLocationIds = lines
        .map((line) => line.locationId)
        .filter((id): id is string => id !== null);
      const lineLocations = lineLocationIds.length
        ? await tx.location.findMany({
            where: { id: { in: lineLocationIds }, organizationId },
            select: { id: true, name: true },
          })
        : [];
      const nameById = new Map(lineLocations.map((l) => [l.id, l.name]));

      const updatedAsset = await tx.asset.findUniqueOrThrow({
        where: { id: assetId },
      });

      const appliedLines: AppliedReleaseLine[] = lines.map((line) => ({
        locationId: line.locationId,
        locationName: line.locationId
          ? nameById.get(line.locationId) ?? null
          : null,
        quantity: line.quantity,
        consumed: line.consumed,
        returned: line.quantity - line.consumed,
      }));

      return {
        asset: updatedAsset,
        consumed: consumedTotal,
        returned: returnedTotal,
        lines: appliedLines,
        multiSource: hasMultipleSources(sourceState.state),
      };
    });

    if (result.multiSource) {
      for (const line of result.lines) {
        if (line.locationId && line.consumed > 0) {
          await createCustodySourceLocationNote({
            userId,
            asset: result.asset,
            locationId: line.locationId,
            locationName: line.locationName,
            quantity: line.consumed,
            verb: "consumed",
          });
        }
      }
    }

    return result;
  } catch (cause) {
    if (cause instanceof ShelfError) {
      throw cause;
    }

    throw new ShelfError({
      cause,
      message:
        "Something went wrong while releasing quantity. Please try again or contact support.",
      additionalData: { assetId, teamMemberId, quantity, organizationId },
      label,
    });
  }
}

export async function moveAssetLocationUnits(
  args: MoveAssetLocationUnitsArgs
): Promise<MoveUnitsResult> {
  const {
    assetId,
    organizationId,
    userId,
    fromLocationId,
    toLocationId,
    quantity,
  } = args;

  try {
    if (quantity <= 0) {
      throw new ShelfError({
        cause: null,
        message: "Quantity must be a positive integer.",
        label,
        status: 400,
        additionalData: { assetId, quantity },
      });
    }

    if (fromLocationId === toLocationId) {
      throw new ShelfError({
        cause: null,
        message: "Source and destination must be different.",
        label,
        status: 400,
        additionalData: { assetId, fromLocationId, toLocationId },
      });
    }

    const moveCorrelationId = crypto.randomUUID();

    const txResult = await db.$transaction(async (tx) => {
      await assertAssetsBelongToOrg(
        { assetIds: [assetId], organizationId },
        tx
      );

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
          additionalData: { assetId, assetType: asset.type },
        });
      }

      await assertLocationBelongsToOrg(
        { locationId: fromLocationId, organizationId },
        tx
      );
      await assertLocationBelongsToOrg(
        { locationId: toLocationId, organizationId },
        tx
      );

      const source = await tx.assetLocation.findFirst({
        where: { assetId, locationId: fromLocationId, assetKitId: null },
        select: { id: true, quantity: true },
      });

      if (!source) {
        throw new ShelfError({
          cause: null,
          message: "Asset is not placed at the source location.",
          label,
          status: 400,
          additionalData: { assetId, fromLocationId },
        });
      }

      if (quantity > source.quantity) {
        const sourceLocation = await tx.location.findFirst({
          where: { id: fromLocationId, organizationId },
          select: { name: true },
        });
        const available =
          formatUnitCount(asset, source.quantity) ?? `${source.quantity} units`;
        const sourceLocationName = sourceLocation?.name ?? "the source";
        throw new ShelfError({
          cause: null,
          message: `Only ${available} available at ${sourceLocationName}.`,
          label,
          status: 400,
          additionalData: {
            assetId,
            fromLocationId,
            requested: quantity,
            available: source.quantity,
          },
        });
      }

      const custodyBefore = await loadCustodySources(tx, {
        assetId,
        total: asset.quantity ?? 0,
      });
      const stockBefore = await readStockState(tx, { assetId, organizationId });

      const sourceRowDeleted = quantity === source.quantity;
      if (sourceRowDeleted) {
        await tx.assetLocation.delete({ where: { id: source.id } });
      } else {
        await tx.assetLocation.update({
          where: { id: source.id },
          data: { quantity: source.quantity - quantity },
        });
      }

      const existingDest = await tx.assetLocation.findFirst({
        where: { assetId, locationId: toLocationId, assetKitId: null },
        select: { id: true, quantity: true },
      });

      let destNewQuantity: number;
      if (existingDest) {
        destNewQuantity = existingDest.quantity + quantity;
        await tx.assetLocation.update({
          where: { id: existingDest.id },
          data: { quantity: destNewQuantity },
        });
      } else {
        destNewQuantity = quantity;
        await tx.assetLocation.create({
          data: {
            assetId,
            locationId: toLocationId,
            organizationId,
            quantity,
          },
        });
      }

      await recordStockChanges(tx, {
        organizationId,
        userId,
        changes: [{ assetId, before: stockBefore }],
      });

      await recordEvents(
        [
          {
            organizationId,
            actorUserId: userId,
            action: "ASSET_LOCATION_CHANGED",
            entityType: "ASSET",
            entityId: assetId,
            assetId,
            locationId: fromLocationId,
            field: "locationId",
            fromValue: fromLocationId,
            toValue: null,
            meta: {
              quantity,
              moveCorrelationId,
              side: "from",
              locationId: fromLocationId,
            },
          },
          {
            organizationId,
            actorUserId: userId,
            action: "ASSET_LOCATION_CHANGED",
            entityType: "ASSET",
            entityId: assetId,
            assetId,
            locationId: toLocationId,
            field: "locationId",
            fromValue: null,
            toValue: toLocationId,
            meta: {
              quantity,
              moveCorrelationId,
              side: "to",
              locationId: toLocationId,
            },
          },
        ],
        tx
      );

      const rehome = await rehomeCustodyForPlacementChange(tx, {
        assetId,
        total: asset.quantity ?? 0,
        before: custodyBefore,
        destinationLocationId: toLocationId,
      });

      return {
        fromQuantity: sourceRowDeleted ? 0 : source.quantity - quantity,
        toQuantity: destNewQuantity,
        sourceRowDeleted,
        rehome,
        assetSnapshot: {
          type: asset.type,
          unitOfMeasure: asset.unitOfMeasure,
          title: asset.title,
        },
      };
    });

    const [user, fromLocation, toLocation] = await Promise.all([
      getUserByID(userId, {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          displayName: true,
        } satisfies Prisma.UserSelect,
      }),
      db.location.findFirst({
        where: { id: fromLocationId, organizationId },
        select: { id: true, name: true },
      }),
      db.location.findFirst({
        where: { id: toLocationId, organizationId },
        select: { id: true, name: true },
      }),
    ]);

    if (user && fromLocation && toLocation) {
      const firstName = user.firstName ?? "";
      const lastName = user.lastName ?? "";
      const displayName = user.displayName;

      await createLocationChangeNote({
        currentLocation: fromLocation,
        newLocation: toLocation,
        firstName,
        lastName,
        displayName,
        assetId,
        userId,
        isRemoving: false,
        organizationId,
        type: txResult.assetSnapshot.type,
        unitOfMeasure: txResult.assetSnapshot.unitOfMeasure,
        quantity,
      });

      await createAssetLocationMoveNotes({
        moves: [
          {
            asset: { id: assetId, ...txResult.assetSnapshot },
            from: fromLocation,
            to: toLocation,
            quantity,
          },
        ],
        actor: { ...user, id: userId },
      });
    }

    await createCustodyRehomeNote({
      result: txResult.rehome,
      asset: {
        id: assetId,
        type: txResult.assetSnapshot.type,
        unitOfMeasure: txResult.assetSnapshot.unitOfMeasure,
      },
      userId,
      organizationId,
    });

    return {
      fromQuantity: txResult.fromQuantity,
      toQuantity: txResult.toQuantity,
      sourceRowDeleted: txResult.sourceRowDeleted,
      moveCorrelationId,
    };
  } catch (cause) {
    if (isLikeShelfError(cause)) {
      throw cause;
    }

    throw new ShelfError({
      cause,
      message:
        "Something went wrong while moving asset units between locations. Please try again or contact support.",
      additionalData: {
        assetId,
        organizationId,
        userId,
        fromLocationId,
        toLocationId,
        quantity,
      },
      label,
    });
  }
}

export async function placeUnplacedUnits(
  args: PlaceUnplacedUnitsArgs
): Promise<PlaceUnplacedUnitsResult> {
  const { assetId, organizationId, userId, toLocationId, quantity } = args;

  try {
    if (quantity <= 0) {
      throw new ShelfError({
        cause: null,
        message: "Quantity must be a positive integer.",
        label,
        status: 400,
        additionalData: { assetId, quantity },
      });
    }

    const moveCorrelationId = crypto.randomUUID();

    const txResult = await db.$transaction(async (tx) => {
      await assertAssetsBelongToOrg(
        { assetIds: [assetId], organizationId },
        tx
      );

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
          message:
            "Placing unplaced units is only available for quantity-tracked assets.",
          label,
          status: 400,
          additionalData: { assetId, assetType: asset.type },
        });
      }

      await assertLocationBelongsToOrg(
        { locationId: toLocationId, organizationId },
        tx
      );

      const manualPlacements = await tx.assetLocation.aggregate({
        where: { assetId, assetKitId: null },
        _sum: { quantity: true },
      });
      const placed = manualPlacements._sum.quantity ?? 0;
      const totalQuantity = asset.quantity ?? 0;
      const unplaced = totalQuantity - placed;

      if (quantity > unplaced) {
        const available =
          formatUnitCount(asset, unplaced) ?? `${unplaced} units`;
        throw new ShelfError({
          cause: null,
          message: `Only ${available} unplaced.`,
          label,
          status: 400,
          additionalData: {
            assetId,
            requested: quantity,
            available: unplaced,
          },
        });
      }

      const custodyBefore = await loadCustodySources(tx, {
        assetId,
        total: totalQuantity,
      });
      const stockBefore = await readStockState(tx, { assetId, organizationId });

      const existingDest = await tx.assetLocation.findFirst({
        where: { assetId, locationId: toLocationId, assetKitId: null },
        select: { id: true, quantity: true },
      });

      let destNewQuantity: number;
      if (existingDest) {
        destNewQuantity = existingDest.quantity + quantity;
        await tx.assetLocation.update({
          where: { id: existingDest.id },
          data: { quantity: destNewQuantity },
        });
      } else {
        destNewQuantity = quantity;
        await tx.assetLocation.create({
          data: {
            assetId,
            locationId: toLocationId,
            organizationId,
            quantity,
          },
        });
      }

      await recordStockChanges(tx, {
        organizationId,
        userId,
        changes: [{ assetId, before: stockBefore }],
      });

      await recordEvents(
        [
          {
            organizationId,
            actorUserId: userId,
            action: "ASSET_LOCATION_CHANGED",
            entityType: "ASSET",
            entityId: assetId,
            assetId,
            locationId: toLocationId,
            field: "locationId",
            fromValue: null,
            toValue: toLocationId,
            meta: {
              quantity,
              moveCorrelationId,
              side: "to",
              locationId: toLocationId,
              placeUnplaced: true,
            },
          },
        ],
        tx
      );

      const rehome = await rehomeCustodyForPlacementChange(tx, {
        assetId,
        total: totalQuantity,
        before: custodyBefore,
        destinationLocationId: toLocationId,
      });

      return {
        toQuantity: destNewQuantity,
        rehome,
        assetSnapshot: {
          type: asset.type,
          unitOfMeasure: asset.unitOfMeasure,
          title: asset.title,
        },
      };
    });

    const [user, toLocation] = await Promise.all([
      getUserByID(userId, {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          displayName: true,
        } satisfies Prisma.UserSelect,
      }),
      db.location.findFirst({
        where: { id: toLocationId, organizationId },
        select: { id: true, name: true },
      }),
    ]);

    if (user && toLocation) {
      const firstName = user.firstName ?? "";
      const lastName = user.lastName ?? "";
      const displayName = user.displayName;

      await createLocationChangeNote({
        currentLocation: null,
        newLocation: toLocation,
        firstName,
        lastName,
        displayName,
        assetId,
        userId,
        isRemoving: false,
        organizationId,
        type: txResult.assetSnapshot.type,
        unitOfMeasure: txResult.assetSnapshot.unitOfMeasure,
        quantity,
      });

      const userLink = wrapUserLinkForNote({
        id: userId,
        displayName,
        firstName,
        lastName,
      });
      const assetForCount = {
        id: assetId,
        title: txResult.assetSnapshot.title,
        type: txResult.assetSnapshot.type,
        unitOfMeasure: txResult.assetSnapshot.unitOfMeasure,
      };
      const assetMarkup = wrapAssetWithCountForNote(assetForCount, quantity);
      const toLink = wrapLinkForNote(
        `/locations/${toLocation.id}`,
        toLocation.name
      );

      await createSystemLocationNote({
        locationId: toLocation.id,
        content: `${userLink} placed ${assetMarkup} at ${toLink}.`,
        userId,
      });
    }

    await createCustodyRehomeNote({
      result: txResult.rehome,
      asset: {
        id: assetId,
        type: txResult.assetSnapshot.type,
        unitOfMeasure: txResult.assetSnapshot.unitOfMeasure,
      },
      userId,
      organizationId,
    });

    return {
      toQuantity: txResult.toQuantity,
      moveCorrelationId,
    };
  } catch (cause) {
    throwIfAssetQuantityOverAllocation(cause, {
      label,
      additionalData: {
        assetId,
        organizationId,
        userId,
        toLocationId,
        quantity,
      },
    });

    if (isLikeShelfError(cause)) {
      throw cause;
    }

    throw new ShelfError({
      cause,
      message:
        "Something went wrong while placing unplaced asset units. Please try again or contact support.",
      additionalData: {
        assetId,
        organizationId,
        userId,
        toLocationId,
        quantity,
      },
      label,
    });
  }
}
