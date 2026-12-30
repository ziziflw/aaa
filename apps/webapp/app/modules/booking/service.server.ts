
import {
  BookingStatus,
  AssetStatus,
  KitStatus,
  AssetType,
} from "@prisma/client";
import type {
  Booking,
  Prisma,
  Organization,
  Asset,
  Kit,
  User,
  UserOrganization,
  Tag,
  OrganizationRoles,
} from "@prisma/client";
import {
  BOOKING_EMPTY_RESERVED_MESSAGE,
  BOOKING_RESERVE_BLOCKED_LABELS,
  kitsWithoutActiveAssetsRefusal,
} from "@shelf/labels";
import type { RolePolicy } from "@shelf/permissions";
import { isBefore } from "date-fns";
import { DateTime } from "luxon";
import { redirect } from "react-router";
import z from "zod";
import type { AuthSession } from "@server/session";
import type { BookingsList } from "~/components/booking/bookings-list-fields";
import { CheckinIntentEnum } from "~/components/booking/checkin-dialog";
import { CheckoutIntentEnum } from "~/components/booking/checkout-dialog";
import type { HeaderData } from "~/components/layout/header/types";
import type { SortingDirection } from "~/components/list/filters/sort-by";
import { partialCheckinAssetsSchema } from "~/components/scanner/drawer/uses/partial-checkin-drawer";
import { partialCheckoutAssetsSchema } from "~/components/scanner/drawer/uses/partial-checkout-drawer";
import { db, type ExtendedPrismaClient } from "~/database/db.server";
import { LONG_TRANSACTION_OPTIONS } from "~/database/transaction-options.server";
import { bookingUpdatesTemplateString } from "~/emails/bookings-updates-template";
import { sendEmail } from "~/emails/mail.server";
import type {
  BookingEmailActor,
  BookingEmailActorLabel,
  BookingForEmail,
} from "~/emails/types";
import { lockAssetsForArchiveGuard } from "~/modules/asset/archive-lock.server";
import {
  ACTIVE_BOOKING_STATUSES,
  assertAssetQuantitiesAvailable,
  getAssetAvailability,
  getAssetAvailabilityBatch,
  RESERVATION_REDUCING_CATEGORIES,
} from "~/modules/asset/availability.server";
import {
  reconcileManualPlacementsForStockDecrease,
  reportAmbiguousPlacementReconcile,
} from "~/modules/asset/placement-reconcile.server";
import {
  isDirectBookingBlockedByKit,
  isQuantityTracked,
} from "~/modules/asset/utils";
import { stripMarkdocDelimiters } from "~/modules/audit/note-content.server";
import {
  assertKitsCheckoutable,
  assertKitsHaveActiveAssets,
  getKitIdsHeldByOtherLiveBookings,
} from "~/modules/booking/kit-holds.server";
import {
  assertModelUnitsNotReservedElsewhere,
  assertOutstandingModelRequestsFit,
  assertReservationBatchWithinLimit,
  claimUnstampedBookingRows,
  fulfilModelRequestsForAssets,
  loadActorBestEffort,
  lockModelsForOutstandingRequests,
  RESERVATION_BATCH_TX_TIMEOUT_MS,
  reserveModelsUpToAvailability,
  writeBookingModelRequestInTx,
} from "~/modules/booking-model-request/service.server";
import type { ReducedModelReservation } from "~/modules/booking-model-request/service.server";
import { checkAndNotifyLowStock } from "~/modules/consumption-log/low-stock.server";
import {
  lockAssetForQuantityUpdate,
  lockAssetRowsForQuantityUpdate,
  lockEveryAssetForQuantityUpdate,
} from "~/modules/consumption-log/quantity-lock.server";
import { createConsumptionLog } from "~/modules/consumption-log/service.server";
import {
  readStockState,
  recordStockChanges,
  type StockChangeInput,
} from "~/modules/consumption-log/stock-ledger.server";
import {
  emitAssetKitDetachmentNotes,
  removeDestroyedUnitsFromKits,
  type DestroyedKitUnitsResult,
  type EmptiedKitMembership,
} from "~/modules/kit/service.server";
import { bookingEmailSubject } from "~/modules/push/messages";
import { assetQtyMeta, formatUnitCount } from "~/utils/asset-quantity";
import {
  bookingAddableStatusClause,
  bookingWriteScopeClause,
  assertCanAddBookingItems,
  assertCanDuplicateBooking,
  validateBookingOwnership,
} from "~/utils/booking-authorization.server";
import {
  canUserRemoveBookingAssets,
  isBookingPendingApproval,
  isBookingApprovalEnabled,
  roleReservesAsRequest,
  BOOKING_APPROVAL_SWITCHES_SELECT,
  BOOKING_APPROVAL_ENABLED_WHERE,
  PENDING_APPROVAL_NOTE_STATUS,
  type BookingApprovalSwitches,
} from "~/utils/bookings";
import { getStatusClasses, isOneDayEvent } from "~/utils/calendar";
import { getClientHint, type ClientHint } from "~/utils/client-hints";
import { DATE_TIME_FORMAT } from "~/utils/constants";
import {
  getFiltersFromRequest,
  updateCookieWithPerPage,
} from "~/utils/cookies.server";
import { calcTimeDifference } from "~/utils/date-fns";
import {
  formatDate,
  resolveFormatPrefs,
  type ResolvedFormatPrefs,
} from "~/utils/date-format";
import { resolveUserFormatPrefsById } from "~/utils/date-format.server";
import {
  assertBulkDeleteConfirmed,
  assertDeleteConfirmedFor,
} from "~/utils/delete-confirmation.server";
import { sendNotification } from "~/utils/emitter/send-notification.server";
import type { ErrorLabel } from "~/utils/error";
import {
  isLikeShelfError,
  isNotFoundError,
  rethrowIfClientError,
  ShelfError,
} from "~/utils/error";
import { getRedirectUrlFromRequest } from "~/utils/http";
import {
  payload,
  getCurrentSearchParams,
  parseData,
} from "~/utils/http.server";
import { ALL_SELECTED_KEY, getParamsValues } from "~/utils/list";
import { Logger } from "~/utils/logger";
import {
  wrapAssetWithCountForNote,
  wrapDateForNote,
  wrapKitsForNote,
  wrapKitsWithDataForNote,
  wrapAssetsWithDataForNote,
  wrapUserLinkForNote,
  wrapLinkForNote,
  wrapBookingStatusForNote,
  wrapCustodianForNote,
  wrapDescriptionForNote,
  wrapNameForNote,
} from "~/utils/markdoc-wrappers";
import {
  assertAssetsAreNotArchived,
  assertAssetsBelongToOrg,
  assertAssetKitsBelongToOrg,
  assertKitsBelongToOrg,
  assertTagsBelongToOrg,
  assertTeamMemberBelongsToOrg,
  assertUserBelongsToOrg,
} from "~/utils/org-validation.server";
import {
  PermissionAction,
  PermissionEntity,
} from "~/utils/permissions/permission.data";
import { hasPermission } from "~/utils/permissions/permission.validator.server";
import type { RoleAccess } from "~/utils/permissions/role-access";
import { QueueNames, scheduler } from "~/utils/scheduler.server";
import { resolveUserDisplayName } from "~/utils/user";
import type { MergeInclude } from "~/utils/utils";
import { buildCalendarCustodian } from "./calendar-custodian";
import { resolveSentUnits } from "./checkin-receipt";
import {
  attributeDispositionsByBookingAsset,
  attributeSessionCheckoutToSlices,
  checkoutSessionsToLogsByAsset,
  compareSlicesForGreedyFill,
  computeDispatchedUnitsTotalByAsset,
  computeSlicesRemainingToCheckOut,
} from "./checkout-attribution";
import {
  bookingMethodClause,
  bookingMethodMeta,
  narrowSelectedBookingAssetIds,
  outstandingSliceIds,
  scannedRowPredicate,
  type BatchSliceId,
  type BookingMethodProvenance,
} from "./checkout-method";
import type { SourceLocationSubmission } from "./checkout-source-location";
import {
  checkinPlacementSources,
  checkinStockEvents,
  parseSourceLocationsFromFormData,
  sliceForDisposition,
  untaggedCheckinPlacementSources,
} from "./checkout-source-location";
import { recordCheckoutSourceLocations } from "./checkout-source-location.server";
import {
  findClashingReservations,
  resolveHeldKits,
} from "./clash-reservations.server";
import { earliestClashStart } from "./clashing-bookings";
import {
  ADDABLE_BOOKING_STATUSES,
  BOOKING_COMMON_INCLUDE,
  BOOKING_INCLUDE_FOR_EMAIL,
  BOOKING_INCLUDE_FOR_RESERVATION_EMAIL,
  BOOKING_SCHEDULER_EVENTS_ENUM,
  BOOKING_WITH_ASSETS_INCLUDE,
  BOOKINGS_LIST_ASSETS_INCLUDE,
  bookingStatusFilterWhereParams,
} from "./constants";
import type {
  ReservationEmailAsset,
  ReservationEmailModelRequest,
} from "./constants";
import { bookingDraftVisibilityClause } from "./draft-visibility";
import {
  assetReservedEmailContent,
  bookingApprovedEmailContent,
  bookingRequestReceivedEmailContent,
  cancelledBookingEmailContent,
  completedBookingEmailContent,
  deletedBookingEmailContent,
  extendBookingEmailContent,
  resolveBookingEmailActor,
  revertedToDraftEmailContent,
  sendBookingUpdatedEmail,
  sendCheckinReminder,
} from "./email-helpers";
import {
  getAssetsStillOutForExtend,
  getKitMembershipIdsStillOut,
  getQuantityAssetIdsStillOut,
  isExtendableStatus,
} from "./extend-eligibility";
import {
  buildAddToActiveBookingBlockerWhere,
  hasAssetBookingConflicts,
  isBookingArchivable,
  isBookingEarlyCheckin,
  isBookingEarlyCheckout,
  outranksReservations,
} from "./helpers";
import {
  findConflictingKits,
  type ConflictingKit,
} from "./kit-conflicts.server";
import { assertScannedUnitsAreNotKitMembers } from "./kit-member-scan-guard.server";
import { getBookingNotificationRecipients } from "./notification-recipients.server";
import type {
  BookingEventType,
  NotificationRecipient,
} from "./notification-recipients.server";
import {
  sendBookingPushToCustodian,
  sendBookingPushToReplacedCustodian,
} from "./push.server";
import {
  actorReservesAsRequest,
  applyRequestGrowthRule,
  requestGrowthRefusal,
} from "./request-change.server";
import { readBookingRequestVersion } from "./request-version.server";
import { resolveSliceKitIds } from "./slice-kit-attribution";
import {
  isSliceOutByMarker,
  makeIsIndividualSliceOutstanding,
} from "./slice-return";
import type {
  BookingLoaderResponse,
  BookingWithExtraInclude,
  ClashingBooking,
  SchedulerData,
} from "./types";
import {
  assertBookingIsCheckinable,
  assertBookingIsApproved,
  assertBookingIsOpen,
  assertBulkSelectionWithinOwnership,
  createBookingConflictConditions,
  lockBookingForStatusCheck,
  touchBookingVersion,
  getBookingOwnershipScope,
  isBookingExpired,
} from "./utils.server";
import { recordEvent, recordEvents } from "../activity-event/service.server";
import type { ActivityEventInput } from "../activity-event/types";
import {
  createSystemBookingNote,
  createSystemBookingNotes,
} from "../booking-note/service.server";
import { createNotes, createNotesPerAsset } from "../note/service.server";

import { TAG_WITH_COLOR_SELECT } from "../tag/constants";
import { USER_NAME_SELECT } from "../user/fields";
import { getUserByID } from "../user/service.server";

const label: ErrorLabel = "Booking";

const bookingDb = db.booking as unknown as Prisma.TransactionClient["booking"];
const assetDb = db.asset as unknown as Prisma.TransactionClient["asset"];
const userDb = db.user as unknown as Prisma.TransactionClient["user"];

type BookingTx = Parameters<Parameters<typeof db.$transaction>[0]>[0];

function assetBatchTx<T>(fn: (tx: BookingTx) => Promise<T>): Promise<T> {
  return db.$transaction(fn, { timeout: RESERVATION_BATCH_TX_TIMEOUT_MS });
}

async function sendBookingEmailToAllRecipients({
  eventType,
  recipients,
  booking,
  buildText,
  buildHeading,
  hints,
  actor,
  actorUserId,
  templateProps,
}: {
  eventType: BookingEventType;
  recipients: NotificationRecipient[];
  booking: BookingForEmail;
  actor: BookingEmailActor | undefined;
  buildText: (textArgs: {
    prefs: ResolvedFormatPrefs;
    actor: BookingEmailActor | undefined;
  }) => string;
  buildHeading: (prefs: ResolvedFormatPrefs) => string;
  hints: ClientHint;
  actorUserId: string | undefined;
  templateProps?: {
    hideViewButton?: boolean;
    cancellationReason?: string;
    revertReason?: string;
    changes?: string[];
    assets?: ReservationEmailAsset[];
    modelRequests?: ReservationEmailModelRequest[];
  };
}) {
  const subject = bookingEmailSubject(eventType, booking.name);

  for (const recipient of recipients) {
    const recipientPrefs = resolveFormatPrefs(recipient, hints);

    const html = await bookingUpdatesTemplateString({
      booking,
      heading: buildHeading(recipientPrefs),
      actor,
      assetCount: booking._count.bookingAssets,
      prefs: recipientPrefs,
      recipientReason: recipient.reason,
      recipientEmail: recipient.email,
      ...templateProps,
    });

    sendEmail({
      to: recipient.email,
      subject,
      text: buildText({ prefs: recipientPrefs, actor }),
      html,
    });
  }

  sendBookingPushToCustodian({
    eventType,
    booking,
    recipients,
    hints,
    actorUserId,
  });
}

async function cancelScheduler(
  booking: Pick<Booking, "id" | "activeSchedulerReference">
) {
  try {
    if (!booking.activeSchedulerReference) {
      Logger.error(
        `Skipping scheduler cancellation for booking ${booking.id} because no activeSchedulerReference was found.`
      );
      return;
    }

    await scheduler.cancel(booking.activeSchedulerReference);
  } catch (cause) {
    Logger.error(
      new ShelfError({
        cause,
        message: "Failed to cancel the scheduler for booking",
        additionalData: { booking },
        label,
      })
    );
  }
}

function plannedEndToPreserve(booking: {
  to: Date | null;
  originalTo: Date | null;
}): Date | undefined {
  return booking.originalTo ? undefined : booking.to ?? undefined;
}

function plannedStartToPreserve(booking: {
  from: Date | null;
  originalFrom: Date | null;
}): Date | undefined {
  return booking.originalFrom ? undefined : booking.from ?? undefined;
}

async function recordBookingStatusChangedEvent({
  organizationId,
  bookingId,
  userId,
  fromStatus,
  toStatus,
}: {
  organizationId: string;
  bookingId: string;
  userId?: string | null;
  fromStatus: BookingStatus;
  toStatus: BookingStatus;
}): Promise<void> {
  try {
    await recordEvent({
      organizationId,
      actorUserId: userId ?? null,
      action: "BOOKING_STATUS_CHANGED",
      entityType: "BOOKING",
      entityId: bookingId,
      bookingId,
      field: "status",
      fromValue: fromStatus,
      toValue: toStatus,
    });
  } catch (err) {
    Logger.error(
      new ShelfError({
        cause: err,
        message: "Failed to record BOOKING_STATUS_CHANGED event",
        additionalData: { bookingId, fromStatus, toStatus },
        label,
      })
    );
  }
}

export async function createStatusTransitionNote({
  bookingId,
  organizationId,
  fromStatus,
  toStatus,
  userId,
  action,
  custodianUserId,
  methodClause = "",
  fromPendingApproval = false,
  toPendingApproval = false,
}: {
  bookingId: string;
  organizationId: string;
  fromStatus: BookingStatus;
  toStatus: BookingStatus;
  userId?: string;
  action?: string;
  custodianUserId?: string;
  methodClause?: string;
  fromPendingApproval?: boolean;
  toPendingApproval?: boolean;
}) {
  const fromStatusBadge = fromPendingApproval
    ? wrapBookingStatusForNote(PENDING_APPROVAL_NOTE_STATUS)
    : wrapBookingStatusForNote(fromStatus, custodianUserId);
  const toStatusBadge = toPendingApproval
    ? wrapBookingStatusForNote(PENDING_APPROVAL_NOTE_STATUS)
    : wrapBookingStatusForNote(toStatus, custodianUserId);
  const transitionAction = toPendingApproval
    ? "requested a reservation"
    : undefined;

  let content: string;

  if (userId) {
    const user = await getUserByID(userId, {
      select: {
        id: true,
        firstName: true,
        lastName: true,
        displayName: true,
      } satisfies Prisma.UserSelect,
    });
    const userLink = wrapUserLinkForNote({ ...user, id: userId });

    const actionText =
      action ||
      transitionAction ||
      getActionTextFromTransition(fromStatus, toStatus);
    content = `${userLink} ${actionText}${methodClause}. Status changed from ${fromStatusBadge} to ${toStatusBadge}`;
  } else {
    const actionText = getSystemActionText(fromStatus, toStatus);
    content = `${actionText}. Status changed from ${fromStatusBadge} to ${toStatusBadge}`;
  }

  await createSystemBookingNote({
    bookingId,
    organizationId,
    content,
  });

  await recordBookingStatusChangedEvent({
    organizationId,
    bookingId,
    userId,
    fromStatus,
    toStatus,
  });
}

function approvalStatusClause(): string {
  return `. Status changed from ${wrapBookingStatusForNote(
    PENDING_APPROVAL_NOTE_STATUS
  )} to ${wrapBookingStatusForNote(BookingStatus.RESERVED)}`;
}

async function pendingApprovalBookingIds({
  organizationId,
  bookings,
}: {
  organizationId: Organization["id"];
  bookings: Pick<Booking, "id" | "status" | "approvedAt">[];
}): Promise<Set<Booking["id"]>> {
  const candidates = bookings.filter((booking) =>
    isBookingPendingApproval({
      status: booking.status,
      approvedAt: booking.approvedAt,
      requireBookingApproval: true,
    })
  );
  if (candidates.length === 0) return new Set();
  const switches = await db.bookingSettings.findUnique({
    where: { organizationId },
    select: BOOKING_APPROVAL_SWITCHES_SELECT,
  });
  if (!isBookingApprovalEnabled(switches)) return new Set();
  return new Set(candidates.map((booking) => booking.id));
}

export function getActionTextFromTransition(
  from: BookingStatus,
  to: BookingStatus
): string {
  const transition = `${from}->${to}`;

  switch (transition) {
    case "DRAFT->RESERVED":
      return "reserved the booking";
    case "RESERVED->DRAFT":
      return "reverted booking to draft";
    case "RESERVED->CANCELLED":
    case "ONGOING->CANCELLED":
    case "OVERDUE->CANCELLED":
      return "cancelled the booking";
    case "RESERVED->ONGOING":
      return "checked-out the booking";
    case "ONGOING->COMPLETE":
    case "OVERDUE->COMPLETE":
      return "checked-in the booking";
    case "COMPLETE->ARCHIVED":
    case "RESERVED->ARCHIVED":
      return "archived the booking";
    case "DRAFT->ARCHIVED":
      return "discarded the draft";
    default:
      return "changed the booking status";
  }
}

export function getSystemActionText(
  from: BookingStatus,
  to: BookingStatus
): string {
  const transition = `${from}->${to}`;

  switch (transition) {
    case "ONGOING->OVERDUE":
      return "Booking became overdue";
    case "COMPLETE->ARCHIVED":
      return "Booking was automatically archived";
    case "RESERVED->ARCHIVED":
      return "Booking was archived";
    default:
      return "Booking status changed";
  }
}

export async function scheduleNextBookingJob({
  data,
  when,
  expected,
}: {
  data: SchedulerData;
  when: Date;
  expected?: { to: Date; activeSchedulerReference: string | null };
}) {
  try {
    const id = await scheduler.sendAfter(
      QueueNames.bookingQueue,
      data,
      {},
      when
    );
    if (expected) {
      const { count } = await bookingDb.updateMany({
        where: {
          id: data.id,
          to: expected.to,
          activeSchedulerReference: expected.activeSchedulerReference,
        },
        data: { activeSchedulerReference: id },
      });
      if (count === 0) {
        await cancelScheduler({ id: data.id, activeSchedulerReference: id });
      }
      return;
    }
    await bookingDb.update({
      where: { id: data.id },
      data: { activeSchedulerReference: id },
    });
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: "Something went wrong while scheduling the next booking job.",
      additionalData: { ...data, when },
      label,
    });
  }
}

export async function scheduleExpiryArchiveJob({
  bookingId,
  to,
  autoArchiveDays,
  hints,
  dedupe = true,
}: {
  bookingId: Booking["id"];
  to: NonNullable<Booking["to"]>;
  autoArchiveDays: number;
  hints: ClientHint;
  dedupe?: boolean;
}) {
  const when = new Date(to);
  when.setDate(when.getDate() + autoArchiveDays);

  await scheduler.sendAfter(
    QueueNames.bookingQueue,
    {
      id: bookingId,
      hints,
      eventType: BOOKING_SCHEDULER_EVENTS_ENUM.autoArchiveExpiredHandler,
    },
    dedupe ? { singletonKey: `booking-auto-archive-expired:${bookingId}` } : {},
    when
  );
}

export async function scheduleExpiryArchiveForExistingReservations({
  organizationId,
  autoArchiveDays,
  hints,
}: {
  organizationId: Organization["id"];
  autoArchiveDays: number;
  hints: ClientHint;
}) {
  const reserved = await bookingDb.findMany({
    where: { organizationId, status: BookingStatus.RESERVED },
    select: { id: true, to: true },
  });

  await Promise.all(
    reserved.map((b) =>
      scheduleExpiryArchiveJob({
        bookingId: b.id,
        to: b.to,
        autoArchiveDays,
        hints,
      })
    )
  );
}

async function reconcileAssetStatusForBookingExit({
  tx,
  assetIds,
  excludeBookingIds,
  organizationId,
}: {
  tx: any;
  assetIds: Asset["id"][];
  excludeBookingIds: Booking["id"][];
  organizationId: Organization["id"];
}): Promise<Map<Asset["id"], AssetStatus>> {
  const uniqueAssetIds = [...new Set(assetIds)];
  const resolvedStatuses = new Map<Asset["id"], AssetStatus>();

  if (uniqueAssetIds.length === 0) return resolvedStatuses;

  try {
    const [slicesStillOut, custodies] = await Promise.all([
      tx.bookingAsset.findMany({
        where: {
          assetId: { in: uniqueAssetIds },
          bookingId: { notIn: excludeBookingIds },
          booking: {
            status: {
              in: [BookingStatus.ONGOING, BookingStatus.OVERDUE],
            },
          },
          checkedOutAt: { not: null },
          checkedInAt: null,
        },
        select: { assetId: true },
        distinct: ["assetId"],
      }),
      tx.custody.findMany({
        where: { assetId: { in: uniqueAssetIds } },
        select: { assetId: true },
        distinct: ["assetId"],
      }),
    ]);

    const heldByAnotherBooking = new Set(
      (slicesStillOut as Array<{ assetId: string }>).map((row) => row.assetId)
    );
    const heldInCustody = new Set(
      (custodies as Array<{ assetId: string }>).map((row) => row.assetId)
    );

    const assetIdsByStatus = new Map<AssetStatus, Asset["id"][]>();
    for (const assetId of uniqueAssetIds) {
      const nextStatus = heldByAnotherBooking.has(assetId)
        ? AssetStatus.CHECKED_OUT
        : heldInCustody.has(assetId)
        ? AssetStatus.IN_CUSTODY
        : AssetStatus.AVAILABLE;
      const bucket = assetIdsByStatus.get(nextStatus);
      if (bucket) {
        bucket.push(assetId);
      } else {
        assetIdsByStatus.set(nextStatus, [assetId]);
      }
      resolvedStatuses.set(assetId, nextStatus);
    }

    for (const [nextStatus, idsForStatus] of assetIdsByStatus) {
      await tx.asset.updateMany({
        where: { id: { in: idsForStatus }, organizationId },
        data: { status: nextStatus },
      });
    }

    return resolvedStatuses;
  } catch (cause) {
    throw new ShelfError({
      cause,
      message:
        "Something went wrong while reconciling asset statuses after a booking exit.",
      additionalData: {
        assetIds: uniqueAssetIds,
        excludeBookingIds,
        organizationId,
      },
      label,
    });
  }
}

async function releaseCheckedOutKits(
  client: Pick<ExtendedPrismaClient, "kit" | "assetKit" | "bookingAsset">,
  {
    kitIds,
    organizationId,
    excludeBookingIds,
  }: {
    kitIds: string[];
    organizationId: string;
    excludeBookingIds: string[];
  }
) {
  if (kitIds.length === 0) return;

  const heldByAnotherBooking = await getKitIdsHeldByOtherLiveBookings(client, {
    kitIds,
    organizationId,
    excludeBookingIds,
  });

  const releasableKitIds = kitIds.filter(
    (kitId) => !heldByAnotherBooking.has(kitId)
  );
  if (releasableKitIds.length === 0) return;

  const checkedOutReleasable = {
    id: { in: releasableKitIds },
    organizationId,
    status: KitStatus.CHECKED_OUT,
  };

  await client.kit.updateMany({
    where: { ...checkedOutReleasable, custody: { isNot: null } },
    data: { status: KitStatus.IN_CUSTODY },
  });
  await client.kit.updateMany({
    where: { ...checkedOutReleasable, custody: { is: null } },
    data: { status: KitStatus.AVAILABLE },
  });
}

async function updateBookingKitStates({
  kitIds,
  status,
  organizationId,
  excludeBookingIds,
}: {
  kitIds: string[];
  status: KitStatus;
  organizationId: string;
  excludeBookingIds: string[];
}) {
  try {
    if (status === KitStatus.AVAILABLE) {
      return await releaseCheckedOutKits(db, {
        kitIds,
        organizationId,
        excludeBookingIds,
      });
    }

    return await db.kit.updateMany({
      where: { id: { in: kitIds }, organizationId },
      data: { status },
    });
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: "Something went wrong while updating the booking kit states.",
      additionalData: { kitIds, status },
      label,
    });
  }
}

export async function createBooking({
  booking,
  assetIds,
  kitSlices,
  modelRequests,
  hints,
}: {
  booking: Pick<
    Booking,
    "name" | "description" | "creatorId" | "organizationId" | "from" | "to"
  > & { custodianTeamMemberId: string; tags: { id: string }[] };

  assetIds: Asset["id"][];

  kitSlices?: KitSliceSpec[];

  modelRequests?: { assetModelId: string; quantity: number }[];

  hints: ClientHint;
}) {
  assertReservationBatchWithinLimit(
    (modelRequests ?? []).map((reservation) => reservation.assetModelId)
  );

  try {
    const dataToCreate: Prisma.BookingCreateInput = {
      name: booking.name,
      from: booking.from,
      to: booking.to,
      description: booking.description,
      status: BookingStatus.DRAFT,
      creator: { connect: { id: booking.creatorId } },
      organization: { connect: { id: booking.organizationId } },
      originalFrom: booking.from,
      originalTo: booking.to,
      custodianTeamMember: {
        connect: { id: booking.custodianTeamMemberId },
      },
    };

    const slices = kitSlices ?? [];

    const dedupedAssetIds = [...new Set(assetIds)];

    const kitSliceAssetIds = new Set(slices.map((s) => s.assetId));

    const archiveGuardAssetIds = [
      ...new Set([...dedupedAssetIds, ...kitSliceAssetIds]),
    ];

    const overlapAssetIds = dedupedAssetIds.filter((id) =>
      kitSliceAssetIds.has(id)
    );
    let individualOverlapAssetIds = new Set<string>();
    if (overlapAssetIds.length > 0) {
      const overlapTypes = await assetDb.findMany({
        where: {
          id: { in: overlapAssetIds },
          organizationId: booking.organizationId,
        },
        select: { id: true, type: true },
      });
      individualOverlapAssetIds = new Set(
        overlapTypes
          .filter((a) => a.type === AssetType.INDIVIDUAL)
          .map((a) => a.id)
      );
    }
    const standaloneCreateAssetIds = dedupedAssetIds.filter(
      (id) => !individualOverlapAssetIds.has(id)
    );

    const standaloneCreateRows = standaloneCreateAssetIds.map((id) => ({
      assetId: id,
    }));

    if (booking.tags.length > 0) {
      dataToCreate.tags = {
        connect: booking.tags,
      };
    }

    const reservations = modelRequests ?? [];

    const reservationActor =
      reservations.length > 0
        ? await loadActorBestEffort(booking.creatorId)
        : null;

    const createdBooking = await db.$transaction(
      async (tx) => {
        const baseTx = tx as unknown as Prisma.TransactionClient;
        await lockAssetsForArchiveGuard(
          tx,
          archiveGuardAssetIds,
          booking.organizationId
        );
        await assertAssetsAreNotArchived(
          {
            assetIds: archiveGuardAssetIds,
            organizationId: booking.organizationId,
            actorUserId: booking.creatorId,
          },
          tx
        );

        if (dedupedAssetIds.length > 0) {
          await assertAssetsBelongToOrg(
            {
              assetIds: dedupedAssetIds,
              organizationId: booking.organizationId,
            },
            tx
          );
        }

        let kitIdByAssetKitId = new Map<string, string>();
        if (slices.length > 0) {
          await assertAssetsBelongToOrg(
            {
              assetIds: slices.map((s) => s.assetId),
              organizationId: booking.organizationId,
            },
            tx
          );
          kitIdByAssetKitId = await assertAssetKitsBelongToOrg(
            {
              assetKitIds: slices.map((s) => s.assetKitId),
              organizationId: booking.organizationId,
            },
            tx
          );
        }

        const bookingAssetRows = [
          ...standaloneCreateRows,
          ...slices.map((s) => ({
            assetId: s.assetId,
            quantity: s.quantity,
            assetKitId: s.assetKitId,
            sourceKitId: kitIdByAssetKitId.get(s.assetKitId) ?? null,
          })),
        ];

        if (bookingAssetRows.length > 0) {
          dataToCreate.bookingAssets = { create: bookingAssetRows };
        }

        if (booking.tags.length > 0) {
          await assertTagsBelongToOrg(
            {
              tagIds: booking.tags.map((t) => t.id),
              organizationId: booking.organizationId,
            },
            tx
          );
        }

        const custodian = await assertTeamMemberBelongsToOrg(
          {
            teamMemberId: booking.custodianTeamMemberId,
            organizationId: booking.organizationId,
          },
          tx
        );

        if (custodian.userId) {
          await assertUserBelongsToOrg(
            {
              userId: custodian.userId,
              organizationId: booking.organizationId,
            },
            tx
          );
          dataToCreate.custodianUser = {
            connect: { id: custodian.userId },
          };
        }

        const created = await baseTx.booking.create({
          data: dataToCreate,
          include: { ...BOOKING_COMMON_INCLUDE, organization: true },
        });

        await recordEvent(
          {
            organizationId: booking.organizationId,
            actorUserId: booking.creatorId,
            action: "BOOKING_CREATED",
            entityType: "BOOKING",
            entityId: created.id,
            bookingId: created.id,
            meta: { assetCount: bookingAssetRows.length },
          },
          tx
        );

        const eventAssetIds = [
          ...new Set([...dedupedAssetIds, ...slices.map((s) => s.assetId)]),
        ];
        if (eventAssetIds.length > 0) {
          const assetTypes = await tx.asset.findMany({
            where: {
              archivedAt: null,
              id: { in: eventAssetIds },
              organizationId: booking.organizationId,
            },
            select: { id: true, type: true, unitOfMeasure: true },
          });
          const assetTypeById = new Map(assetTypes.map((a) => [a.id, a]));

          const addedQtyByAssetId = new Map<string, number>();
          for (const sid of dedupedAssetIds) {
            addedQtyByAssetId.set(sid, (addedQtyByAssetId.get(sid) ?? 0) + 1);
          }
          for (const slice of slices) {
            addedQtyByAssetId.set(
              slice.assetId,
              (addedQtyByAssetId.get(slice.assetId) ?? 0) + slice.quantity
            );
          }

          await recordEvents(
            eventAssetIds.map((assetId) => {
              const asset = assetTypeById.get(assetId);
              return {
                organizationId: booking.organizationId,
                actorUserId: booking.creatorId,
                action: "BOOKING_ASSETS_ADDED" as const,
                entityType: "BOOKING" as const,
                entityId: created.id,
                bookingId: created.id,
                assetId,
                meta: asset
                  ? assetQtyMeta(asset, addedQtyByAssetId.get(assetId))
                  : {},
              };
            }),
            tx
          );
        }

        if (reservationActor) {
          const quantityByModelId = new Map<string, number>();
          for (const reservation of reservations) {
            quantityByModelId.set(
              reservation.assetModelId,
              (quantityByModelId.get(reservation.assetModelId) ?? 0) +
                reservation.quantity
            );
          }
          const orderedModelIds = [...quantityByModelId.keys()].sort();

          for (const assetModelId of orderedModelIds) {
            await writeBookingModelRequestInTx(tx, {
              bookingId: created.id,
              assetModelId,
              quantity: quantityByModelId.get(assetModelId)!,
              organizationId: booking.organizationId,
              userId: booking.creatorId,
              actor: reservationActor,
            });
          }
        }

        return created;
      },
      { timeout: RESERVATION_BATCH_TX_TIMEOUT_MS }
    );

    return createdBooking;
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: isLikeShelfError(cause)
        ? cause.message
        : "Something went wrong while trying to create or update the booking. Please try again or contact support.",
      additionalData: { booking, hints, modelRequests },
      label,
      shouldBeCaptured: isLikeShelfError(cause)
        ? cause.shouldBeCaptured
        : undefined,
    });
  }
}

export async function updateBasicBooking({
  id,
  name,
  from,
  to,
  custodianTeamMemberId,
  description,
  organizationId,
  tags,
  userId,
  hints,
}: Partial<
  Pick<
    Booking,
    | "id"
    | "name"
    | "from"
    | "to"
    | "custodianTeamMemberId"
    | "description"
    | "organizationId"
  >
> &
  Pick<Booking, "id" | "organizationId"> & {
    tags: { id: string }[];
    userId?: User["id"];
    hints?: ClientHint;
  }) {
  try {
    const booking = await bookingDb
      .findUniqueOrThrow({
        where: { id, organizationId },
        select: {
          id: true,
          status: true,
          custodianUserId: true,
          custodianTeamMemberId: true,
          name: true,
          description: true,
          from: true,
          to: true,
          custodianTeamMember: {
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
          custodianUser: {
            select: {
              id: true,
              email: true,
              firstName: true,
              lastName: true,
              displayName: true,
            },
          },
          tags: {
            select: {
              id: true,
              name: true,
            },
          },
        },
      })
      .catch((cause) => {
        throw new ShelfError({
          cause,
          status: 404,
          message:
            "Could not find booking or the booking exists in another workspace.",
          label,
        });
      });

    const oldCustodianEmail = booking.custodianUser?.email;

    const tagIds = tags?.map((t) => t.id) ?? [];
    if (tagIds.length > 0) {
      await assertTagsBelongToOrg({ tagIds, organizationId });
    }

    const dataToUpdate: Prisma.BookingUpdateInput = {
      name,
      description,
      tags: {
        set: [],
        connect: tags,
      },
    };

    const notAllowedStatus: BookingStatus[] = [
      "COMPLETE",
      "ARCHIVED",
      "CANCELLED",
    ];

    if (notAllowedStatus.includes(booking.status)) {
      throw new ShelfError({
        cause: null,
        title: "Update failed",
        message: "Booking update is not allowed at this state of booking",
        label,
        status: 400,
        shouldBeCaptured: false,
      });
    }

    if (booking.status === BookingStatus.DRAFT) {
      dataToUpdate.from = from;
      dataToUpdate.to = to;

      if (from) {
        dataToUpdate.originalFrom = from;
      }

      if (to) {
        dataToUpdate.originalTo = to;
      }

      if (custodianTeamMemberId) {
        const custodian = await assertTeamMemberBelongsToOrg({
          teamMemberId: custodianTeamMemberId,
          organizationId,
        });

        dataToUpdate.custodianTeamMember = {
          connect: { id: custodianTeamMemberId },
        };

        if (custodian.userId) {
          await assertUserBelongsToOrg({
            userId: custodian.userId,
            organizationId,
          });
          dataToUpdate.custodianUser = {
            connect: { id: custodian.userId },
          };
        } else if (booking.custodianUserId) {
          dataToUpdate.custodianUser = {
            disconnect: true,
          };
        }
      } else {
        throw new ShelfError({
          cause: null,
          title: "Update failed",
          message:
            "Custodian team member is required to update booking. This should not happen. Please refresh the page and try agian. If the issue persists, contact support",
          label,
        });
      }
    }

    const updatedBooking = await db.$transaction(async (tx) => {
      if (booking.status === BookingStatus.DRAFT) {
        const lockedStatus = await lockBookingForStatusCheck(
          tx,
          booking.id,
          organizationId
        );
        if (lockedStatus !== BookingStatus.DRAFT) {
          throw new ShelfError({
            cause: null,
            title: "Update failed",
            message:
              "This booking changed while you were editing it. Reload the page and try again.",
            additionalData: { bookingId: booking.id, lockedStatus },
            label,
            status: 409,
            shouldBeCaptured: false,
          });
        }
      }

      return tx.booking.update({
        where: { id: booking.id },
        data: dataToUpdate,
      });
    });

    const user = userId
      ? await getUserByID(userId, {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            displayName: true,
          } satisfies Prisma.UserSelect,
        })
      : null;
    const userLink = user ? wrapUserLinkForNote(user) : "**System**";

    const changes: string[] = [];

    const actingPrefs = userId
      ? await resolveUserFormatPrefsById(userId, hints ?? null)
      : null;

    const formatDateForEmail = (date: Date) =>
      actingPrefs
        ? formatDate(date, actingPrefs, { includeTime: true })
        : date.toISOString();

    if (name && name !== booking.name) {
      await createSystemBookingNote({
        bookingId: booking.id,
        organizationId,
        content: `${userLink} changed booking name from ${wrapNameForNote(
          booking.name
        )} to ${wrapNameForNote(name)}.`,
      });
      changes.push(`Booking name changed from "${booking.name}" to "${name}"`);
    }

    if (description !== undefined && description !== booking.description) {
      const oldDesc = booking.description || "(empty)";
      const newDesc = description || "(empty)";

      const descriptionChange = wrapDescriptionForNote(oldDesc, newDesc);

      await createSystemBookingNote({
        bookingId: booking.id,
        organizationId,
        content: `${userLink} changed booking description from ${descriptionChange}.`,
      });
      changes.push("Booking description was updated");
    }

    const fromDateChanged =
      !!from && !!booking.from && from.getTime() !== booking.from.getTime();
    if (fromDateChanged) {
      await createSystemBookingNote({
        bookingId: booking.id,
        organizationId,
        content: `${userLink} changed booking start date from ${wrapDateForNote(
          booking.from!
        )} to ${wrapDateForNote(from!)}.`,
      });
      changes.push(
        `Start date changed from ${formatDateForEmail(
          booking.from!
        )} to ${formatDateForEmail(from!)}`
      );
    }

    const toDateChanged =
      !!to && !!booking.to && to.getTime() !== booking.to.getTime();
    if (toDateChanged) {
      await createSystemBookingNote({
        bookingId: booking.id,
        organizationId,
        content: `${userLink} changed booking end date from ${wrapDateForNote(
          booking.to!
        )} to ${wrapDateForNote(to!)}.`,
      });
      changes.push(
        `End date changed from ${formatDateForEmail(
          booking.to!
        )} to ${formatDateForEmail(to!)}`
      );
    }

    try {
      if (fromDateChanged) {
        await recordEvent({
          organizationId,
          actorUserId: userId ?? null,
          action: "BOOKING_DATES_CHANGED",
          entityType: "BOOKING",
          entityId: booking.id,
          bookingId: booking.id,
          field: "from",
          fromValue: booking.from!.toISOString(),
          toValue: from!.toISOString(),
        });
      }
      if (toDateChanged) {
        await recordEvent({
          organizationId,
          actorUserId: userId ?? null,
          action: "BOOKING_DATES_CHANGED",
          entityType: "BOOKING",
          entityId: booking.id,
          bookingId: booking.id,
          field: "to",
          fromValue: booking.to!.toISOString(),
          toValue: to!.toISOString(),
        });
      }
    } catch (err) {
      Logger.error(
        new ShelfError({
          cause: err,
          message: "Failed to record updateBasicBooking date events",
          additionalData: { bookingId: booking.id },
          label,
        })
      );
    }

    if (
      custodianTeamMemberId &&
      custodianTeamMemberId !== booking.custodianTeamMemberId
    ) {
      const oldCustodianName = booking.custodianUser
        ? resolveUserDisplayName(booking.custodianUser)
        : booking.custodianTeamMember?.name ?? "Unknown";

      try {
        const newCustodian = await db.teamMember.findFirst({
          where: { id: custodianTeamMemberId, organizationId },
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
        });

        if (newCustodian) {
          let custodianChangeMessage = `${userLink} changed booking custodian`;

          if (booking.custodianTeamMember) {
            const oldCustodianFormatted = wrapCustodianForNote({
              teamMember: booking.custodianTeamMember,
            });
            custodianChangeMessage += ` from ${oldCustodianFormatted}`;
          }

          const newCustodianFormatted = wrapCustodianForNote({
            teamMember: newCustodian,
          });
          custodianChangeMessage += ` to ${newCustodianFormatted}.`;

          await createSystemBookingNote({
            bookingId: booking.id,
            organizationId,
            content: custodianChangeMessage,
          });

          const newCustodianName = newCustodian.user
            ? resolveUserDisplayName(newCustodian.user)
            : newCustodian.name;
          changes.push(
            `Custodian changed from ${oldCustodianName} to ${newCustodianName}`
          );
        }
      } catch (_error) {
        await createSystemBookingNote({
          bookingId: booking.id,
          organizationId,
          content: `${userLink} changed booking custodian assignment.`,
        });
        changes.push("Custodian assignment was changed");
      }
    }

    const oldTagIds = booking.tags.map((tag) => tag.id).sort();
    const newTagIds = tags.map((tag) => tag.id).sort();

    if (JSON.stringify(oldTagIds) !== JSON.stringify(newTagIds)) {
      const oldTagNames =
        booking.tags
          .map((tag) => stripMarkdocDelimiters(tag.name))
          .join(", ") || "(none)";

      const newTags = await db.tag.findMany({
        where: { id: { in: newTagIds }, organizationId },
        select: { name: true },
      });
      const newTagNames =
        newTags.map((tag) => stripMarkdocDelimiters(tag.name)).join(", ") ||
        "(none)";

      await createSystemBookingNote({
        bookingId: booking.id,
        organizationId,
        content: `${userLink} changed booking tags from ${wrapNameForNote(
          oldTagNames
        )} to ${wrapNameForNote(newTagNames)}.`,
      });
      changes.push(`Tags changed from "${oldTagNames}" to "${newTagNames}"`);
    }

    if (changes.length > 0 && hints && userId) {
      const custodianChanged =
        custodianTeamMemberId &&
        custodianTeamMemberId !== booking.custodianTeamMemberId;

      void sendBookingUpdatedEmail({
        bookingId: booking.id,
        organizationId,
        userId,
        changes,
        hints,
        oldCustodianEmail: custodianChanged
          ? oldCustodianEmail ?? undefined
          : undefined,
      });
    }

    return updatedBooking;
  } catch (cause) {
    throw new ShelfError({
      cause,
      label,
      title: "Update failed",
      message: isLikeShelfError(cause)
        ? cause.message
        : "Could not update the details of booking",
    });
  }
}

type KitsBookedElsewhereArgs = {
  slices: BookingSliceKitProvenance[];
  bookingId: Booking["id"];
  from: Date | string | null | undefined;
  to: Date | string | null | undefined;
  organizationId: Organization["id"];
  ignoreReservedConflicts?: boolean;
};

export async function findKitsBookedElsewhere(
  {
    slices,
    bookingId,
    from,
    to,
    organizationId,
    ignoreReservedConflicts = false,
  }: KitsBookedElsewhereArgs,
  client: Pick<ExtendedPrismaClient, "assetKit" | "bookingAsset"> = db
): Promise<(ConflictingKit & { assetIds: string[] })[]> {
  const liveKitSlices = slices.filter((slice) => Boolean(slice.assetKitId));
  if (liveKitSlices.length === 0) return [];

  const assetIdsByKitId = await getKitIdsByBookingSlices({
    slices: liveKitSlices,
    organizationId,
    client,
  });

  const conflicting = await findConflictingKits(
    {
      kitIds: [...assetIdsByKitId.keys()],
      bookingId,
      from,
      to,
      organizationId,
      ignoreReservedConflicts,
    },
    client
  );

  return conflicting.map((kit) => ({
    ...kit,
    assetIds: [...(assetIdsByKitId.get(kit.id) ?? [])],
  }));
}

async function assertKitsNotBookedElsewhere(
  { action, ...args }: KitsBookedElsewhereArgs & { action: string },
  client: Pick<ExtendedPrismaClient, "assetKit" | "bookingAsset"> = db
) {
  const { bookingId } = args;
  const conflicting = await findKitsBookedElsewhere(args, client);
  if (conflicting.length === 0) return;

  const names = conflicting
    .slice(0, 3)
    .map((kit) => kit.name)
    .join(", ");
  const more =
    conflicting.length > 3 ? ` and ${conflicting.length - 3} more` : "";

  throw new ShelfError({
    cause: null,
    status: 400,
    label,
    title: "Booking conflict",
    message: `Cannot ${action}. Some kits are already booked or checked out for an overlapping period: ${names}${more}. Please remove them and try again.`,
    additionalData: { bookingId, kitIds: conflicting.map((k) => k.id) },
    shouldBeCaptured: false,
  });
}

export async function reserveBooking({
  id,
  name,
  from,
  to,
  custodianTeamMemberId,
  description,
  organizationId,
  hints,
  alertsOrgOnReservation,
  actorApprovalSetting,
  tags,
  userId,
  seesAllBookings = false,
}: Partial<
  Pick<
    Booking,
    | "id"
    | "name"
    | "from"
    | "to"
    | "custodianTeamMemberId"
    | "description"
    | "organizationId"
  >
> &
  Pick<Booking, "id" | "organizationId"> & {
    hints: ClientHint;
    alertsOrgOnReservation: boolean;
    actorApprovalSetting: RolePolicy["bookings"]["approvalSetting"] | null;
    tags: { id: string }[];
    userId?: User["id"];
    seesAllBookings?: boolean;
  }) {
  try {
    const bookingFound = await bookingDb
      .findUniqueOrThrow({
        where: { id, organizationId },
        include: {
          ...BOOKING_INCLUDE_FOR_RESERVATION_EMAIL,
          bookingAssets: {
            include: {
              asset: {
                select: {
                  ...BOOKING_INCLUDE_FOR_RESERVATION_EMAIL.bookingAssets.include
                    .asset.select,
                  status: true,
                  unitOfMeasure: true,
                  assetModelId: true,
                  bookingAssets: {
                    ...createBookingConflictConditions({
                      currentBookingId: id,
                      fromDate: from,
                      toDate: to,
                    }),
                    select: {
                      id: true,
                      quantity: true,
                      booking: {
                        select: { id: true, status: true, name: true },
                      },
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
          label,
          message:
            "Booking not found. Are you sure it exists in current workspace?",
          shouldBeCaptured: !isNotFoundError(cause),
        });
      });

    if (bookingFound.status !== BookingStatus.DRAFT) {
      throw new ShelfError({
        cause: null,
        label,
        status: 400,
        shouldBeCaptured: false,
        message: `This booking is already ${bookingFound.status.toLowerCase()}. Only DRAFT bookings can be reserved.`,
      });
    }

    await assertAssetsAreNotArchived({
      assetIds: [
        ...new Set(bookingFound.bookingAssets.map((ba) => ba.asset.id)),
      ],
      organizationId,
      fix: "remove-from-booking",
      actorUserId: userId,
    });

    if (from && to && bookingFound.bookingAssets) {
      const conflictedAssets = bookingFound.bookingAssets
        .map((ba) => ba.asset)
        .filter((asset) => hasAssetBookingConflicts(asset, id));

      if (conflictedAssets.length > 0) {
        const conflictedAssetNames = conflictedAssets
          .slice(0, 3)
          .map((asset) => asset.title)
          .join(", ");
        const additionalCount =
          conflictedAssets.length > 3 ? conflictedAssets.length - 3 : 0;
        const additionalText =
          additionalCount > 0 ? ` and ${additionalCount} more` : "";

        throw new ShelfError({
          cause: null,
          label,
          title: "Booking conflict",
          message: `Cannot reserve booking. Some assets are already booked or checked out: ${conflictedAssetNames}${additionalText}. Please remove conflicted assets and try again.`,
          status: 400,
          shouldBeCaptured: false,
        });
      }
    }

    await assertKitsNotBookedElsewhere({
      slices: bookingFound.bookingAssets,
      bookingId: id,
      from,
      to,
      organizationId,
      action: "reserve booking",
    });

    if (!from || !to) {
      throw new ShelfError({
        cause: null,
        label,
        message: "Booking dates are missing.",
        status: 400,
        shouldBeCaptured: false,
      });
    }

    if (from && isBefore(from, new Date())) {
      throw new ShelfError({
        cause: null,
        label,
        message: "Booking start date should be in future.",
        status: 400,
        shouldBeCaptured: false,
      });
    }

    if (to && isBefore(to, from)) {
      throw new ShelfError({
        cause: null,
        label,
        message: "Booking end date should be after start date.",
        status: 400,
        shouldBeCaptured: false,
      });
    }

    const tagIds = tags?.map((t) => t.id) ?? [];
    if (tagIds.length > 0) {
      await assertTagsBelongToOrg({ tagIds, organizationId });
    }

    const approvalSettings = await db.bookingSettings.findUnique({
      where: { organizationId },
      select: BOOKING_APPROVAL_SWITCHES_SELECT,
    });
    const needsApproval = roleReservesAsRequest({
      approvalSetting: actorApprovalSetting,
      settings: approvalSettings,
    });

    const dataToUpdate: Prisma.BookingUpdateInput = {
      status: BookingStatus.RESERVED,
      name,
      description,
      tags: {
        set: [],
        connect: tags,
      },
      approvedAt: needsApproval ? null : new Date(),
      approvedBy:
        needsApproval || !userId
          ? { disconnect: true }
          : { connect: { id: userId } },
    };

    dataToUpdate.from = from;
    dataToUpdate.originalFrom = from;

    dataToUpdate.to = to;
    dataToUpdate.originalTo = to;

    if (custodianTeamMemberId) {
      const custodian = await assertTeamMemberBelongsToOrg({
        teamMemberId: custodianTeamMemberId,
        organizationId,
      });

      dataToUpdate.custodianTeamMember = {
        connect: { id: custodianTeamMemberId },
      };

      if (custodian.userId) {
        await assertUserBelongsToOrg({
          userId: custodian.userId,
          organizationId,
        });
        dataToUpdate.custodianUser = {
          connect: { id: custodian.userId },
        };
      } else if (bookingFound.custodianUserId) {
        dataToUpdate.custodianUser = {
          disconnect: true,
        };
      }
    } else {
      throw new ShelfError({
        cause: null,
        title: "Update failed",
        message:
          "Custodian team member is required to update booking. This should not happen. Please refresh the page and try agian. If the issue persists, contact support",
        label,
      });
    }

    const qtyTrackedBookingAssets = bookingFound.bookingAssets.filter(
      (ba) => isQuantityTracked(ba.asset) && ba.assetKitId == null
    );
    const uniqueQtyTrackedAssetIds = Array.from(
      new Set(qtyTrackedBookingAssets.map((ba) => ba.asset.id))
    );

    const updatedBooking = await db.$transaction(async (tx) => {
      const lockedStatus = await lockBookingForStatusCheck(
        tx,
        id,
        organizationId
      );
      if (lockedStatus !== BookingStatus.DRAFT) {
        throw new ShelfError({
          cause: null,
          label,
          status: 400,
          shouldBeCaptured: false,
          message: `This booking is already ${lockedStatus.toLowerCase()}. Only DRAFT bookings can be reserved.`,
          additionalData: { bookingId: id, status: lockedStatus },
        });
      }

      const sliceCount = await tx.bookingAsset.count({
        where: { bookingId: id },
      });

      if (sliceCount === 0) {
        const modelRequestCount = await tx.bookingModelRequest.count({
          where: { bookingId: id },
        });

        if (modelRequestCount === 0) {
          throw new ShelfError({
            cause: null,
            label,
            title: "Nothing to reserve",
            message: BOOKING_RESERVE_BLOCKED_LABELS.NOTHING_TO_RESERVE,
            status: 400,
            shouldBeCaptured: false,
          });
        }
      }

      if (sliceCount > 0) {
        const unavailableSlice = await tx.bookingAsset.findFirst({
          where: { bookingId: id, asset: { availableToBook: false } },
          select: { id: true },
        });

        if (unavailableSlice) {
          throw new ShelfError({
            cause: null,
            label,
            title: "Unavailable assets",
            message: BOOKING_RESERVE_BLOCKED_LABELS.UNAVAILABLE_ASSETS,
            status: 400,
            shouldBeCaptured: false,
          });
        }
      }

      if (uniqueQtyTrackedAssetIds.length > 0) {
        const assetById = new Map(
          qtyTrackedBookingAssets.map((ba) => [ba.asset.id, ba.asset])
        );

        const requestedQtyByAssetId = new Map<string, number>();
        for (const ba of qtyTrackedBookingAssets) {
          requestedQtyByAssetId.set(
            ba.asset.id,
            (requestedQtyByAssetId.get(ba.asset.id) ?? 0) + ba.quantity
          );
        }

        await lockEveryAssetForQuantityUpdate(
          tx,
          uniqueQtyTrackedAssetIds,
          organizationId
        );

        await assertAssetQuantitiesAvailable(
          uniqueQtyTrackedAssetIds.map((assetId) => ({
            assetId,
            requestedQuantity: requestedQtyByAssetId.get(assetId) ?? 0,
            assetTitle: assetById.get(assetId)?.title ?? "",
            unitOfMeasure: assetById.get(assetId)?.unitOfMeasure,
          })),
          {
            organizationId,
            tx,
            window: from && to ? { from, to } : null,
            excludeBookingId: id,
          }
        );
      }

      const namedIndividualAssets = bookingFound.bookingAssets
        .filter((ba) => ba.asset.type === AssetType.INDIVIDUAL)
        .map((ba) => ba.asset);

      await assertOutstandingModelRequestsFit({
        bookingId: id,
        organizationId,
        from,
        to,
        action: "reserve booking",
        alsoLockAssetModelIds: namedIndividualAssets
          .map((asset) => asset.assetModelId)
          .filter((assetModelId): assetModelId is string => !!assetModelId),
        tx,
        hints,
        userId,
        revealOtherBookings: seesAllBookings,
      });

      await assertModelUnitsNotReservedElsewhere({
        assets: namedIndividualAssets,
        bookingId: id,
        bookingStatus: bookingFound.status,
        organizationId,
        from,
        to,
        tx,
        hints,
        userId,
        revealOtherBookings: seesAllBookings,
      });

      return tx.booking.update({
        where: { id: bookingFound.id },
        data: dataToUpdate,
      });
    }, LONG_TRANSACTION_OPTIONS);

    const { hours } = calcTimeDifference(updatedBooking.from!, new Date());
    const moreThanOneHourToCheckOut = hours > 1;


    if (moreThanOneHourToCheckOut) {
      const when = new Date(from);
      when.setHours(when.getHours() - 1);

      await scheduleNextBookingJob({
        data: {
          id: bookingFound.id,
          hints,
          eventType: BOOKING_SCHEDULER_EVENTS_ENUM.checkoutReminder,
        },
        when,
      });
    }

    const expiryArchiveSettings = await db.bookingSettings.findUnique({
      where: { organizationId },
      select: { autoArchiveExpiredReservations: true, autoArchiveDays: true },
    });
    if (expiryArchiveSettings?.autoArchiveExpiredReservations) {
      try {
        await scheduleExpiryArchiveJob({
          bookingId: bookingFound.id,
          to,
          autoArchiveDays: expiryArchiveSettings.autoArchiveDays,
          hints,
        });
      } catch (cause) {
        Logger.error(
          new ShelfError({
            cause,
            message:
              "Failed to schedule auto-archive-expired job after reserving booking",
            additionalData: { bookingId: bookingFound.id, organizationId },
            label,
            shouldBeCaptured: false,
          })
        );
      }
    }

    const reservedBooking = await bookingDb.findUniqueOrThrow({
      where: { id: updatedBooking.id, organizationId },
      include: BOOKING_INCLUDE_FOR_RESERVATION_EMAIL,
    });

    const recipients = await getBookingNotificationRecipients({
      booking: reservedBooking,
      eventType: "RESERVATION",
      organizationId,
      editorUserId: userId,
      alertsOrgOnReservation,
    });

    if (recipients.length > 0) {
      const custodian = reservedBooking.custodianUser
        ? resolveUserDisplayName(reservedBooking.custodianUser)
        : reservedBooking.custodianTeamMember?.name ?? "";

      const outstandingModelRequests = reservedBooking.modelRequests
        .filter((req) => req.fulfilledAt === null)
        .map((req) => ({
          quantity: req.quantity - req.fulfilledQuantity,
          modelName: req.assetModel.name,
        }));

      const actor = await resolveBookingEmailActor({
        userId,
        label: "Reserved by",
      });

      await sendBookingEmailToAllRecipients({
        eventType: needsApproval ? "REQUEST_RECEIVED" : "RESERVATION",
        recipients,
        booking: reservedBooking,
        buildText: (textArgs) =>
          (needsApproval
            ? bookingRequestReceivedEmailContent
            : assetReservedEmailContent)({
            ...textArgs,
            bookingName: reservedBooking.name,
            assetsCount: reservedBooking._count.bookingAssets,
            custodian,
            from,
            to,
            bookingId: reservedBooking.id,
            customEmailFooter: reservedBooking.organization.customEmailFooter,
            modelRequests: outstandingModelRequests,
          }),
        buildHeading: () =>
          needsApproval
            ? `Booking request for ${custodian}, waiting for approval`
            : `Booking reservation for ${custodian}`,
        hints,
        actor,
        actorUserId: userId,
        templateProps: {
          assets: reservedBooking.bookingAssets,
          modelRequests: reservedBooking.modelRequests,
        },
      });
    }

    if (
      bookingFound.custodianUserId &&
      bookingFound.custodianUserId !== reservedBooking.custodianUserId
    ) {
      sendBookingPushToReplacedCustodian({
        booking: reservedBooking,
        replacedCustodianUserId: bookingFound.custodianUserId,
        actorUserId: userId,
      });
    }

    await createStatusTransitionNote({
      bookingId: updatedBooking.id,
      organizationId,
      fromStatus: bookingFound.status,
      toStatus: updatedBooking.status,
      userId,
      custodianUserId: updatedBooking.custodianUserId || undefined,
      toPendingApproval: needsApproval,
    });

    return updatedBooking;
  } catch (cause) {
    throw new ShelfError({
      cause,
      label,
      message: isLikeShelfError(cause)
        ? cause.message
        : "Could not reserve the booking.",
    });
  }
}

async function scheduleCheckinReminderForBooking(
  booking: { id: string; to: Date | null },
  hints: ClientHint,
  organizationId: string,
  actorUserId: string | undefined
) {
  const effectiveTo = booking.to;
  if (!effectiveTo) {
    return;
  }

  const { hours } = calcTimeDifference(effectiveTo, new Date());
  const lessThanOneHourToCheckin = hours < 1;

  if (lessThanOneHourToCheckin) {
    const bookingForEmail = await bookingDb.findUniqueOrThrow({
      where: { id: booking.id },
      include: BOOKING_INCLUDE_FOR_EMAIL,
    });

    await sendCheckinReminder(
      bookingForEmail,
      bookingForEmail._count.bookingAssets,
      hints,
      organizationId,
      { actorUserId }
    );

    const when = new Date(effectiveTo);
    await scheduleNextBookingJob({
      data: {
        id: booking.id,
        hints,
        eventType: BOOKING_SCHEDULER_EVENTS_ENUM.overdueHandler,
      },
      when,
    });
  } else {
    const when = new Date(effectiveTo);
    when.setHours(when.getHours() - 1);
    await scheduleNextBookingJob({
      data: {
        id: booking.id,
        hints,
        eventType: BOOKING_SCHEDULER_EVENTS_ENUM.checkinReminder,
      },
      when,
    });
  }
}

async function readFullCheckoutDepartures(
  tx: any,
  bookingId: Booking["id"]
): Promise<{
  departingSlices: Array<{
    id: string;
    assetId: string;
    assetKitId: string | null;
    quantity: number;
  }>;
  checkoutTopUps: Array<{
    id: string;
    assetId: string;
    assetKitId: string | null;
    residue: number;
  }>;
}> {
  const preStampedQtySlices = (await tx.bookingAsset.findMany({
    where: {
      bookingId,
      checkedOutAt: { not: null },
      asset: { type: AssetType.QUANTITY_TRACKED },
    },
    select: { id: true, assetId: true, quantity: true, assetKitId: true },
  })) as Array<{
    id: string;
    assetId: string;
    quantity: number;
    assetKitId: string | null;
  }>;
  const checkoutTopUps: Array<{
    id: string;
    assetId: string;
    assetKitId: string | null;
    residue: number;
  }> = [];
  if (preStampedQtySlices.length > 0) {
    const priorSessions = (await tx.partialBookingCheckout.findMany({
      where: { bookingId },
      select: { assetIds: true, quantities: true, bookingAssetIds: true },
    })) as Array<{
      assetIds: string[];
      quantities: number[];
      bookingAssetIds: string[];
    }>;
    const logsByAsset = checkoutSessionsToLogsByAsset(
      priorSessions,
      () => true
    );
    const slicesByAsset = new Map<string, typeof preStampedQtySlices>();
    for (const s of preStampedQtySlices) {
      const group = slicesByAsset.get(s.assetId);
      if (group) group.push(s);
      else slicesByAsset.set(s.assetId, [s]);
    }
    for (const [assetId, group] of slicesByAsset) {
      const attributed = attributeDispositionsByBookingAsset({
        bookingAssetRows: group.map((s) => ({
          id: s.id,
          quantity: s.quantity,
          assetKitId: s.assetKitId,
        })),
        consumptionLogs: logsByAsset.get(assetId) ?? [],
      });
      for (const s of group) {
        const units = attributed.get(s.id) ?? 0;
        if (units > 0 && units < s.quantity) {
          checkoutTopUps.push({
            id: s.id,
            assetId: s.assetId,
            assetKitId: s.assetKitId,
            residue: s.quantity - units,
          });
        }
      }
    }
  }

  const departingSlices = await tx.bookingAsset.findMany({
    where: {
      bookingId,
      OR: [
        { checkedOutAt: null },
        { checkedOutAt: { not: null }, checkedInAt: { not: null } },
      ],
    },
    select: { id: true, assetId: true, assetKitId: true, quantity: true },
  });

  return { departingSlices, checkoutTopUps };
}

export async function assertRequestMayBeCheckedOut({
  bookingId,
  organizationId,
}: {
  bookingId: Booking["id"];
  organizationId: Organization["id"];
}): Promise<void> {
  await assertRequestApprovedWithinTx(db, {
    bookingId,
    organizationId,
    actorUserId: null,
  });
}

export async function assertRequestApprovedWithinTx(
  tx: Pick<typeof db, "booking" | "bookingSettings" | "userOrganization">,
  {
    bookingId,
    organizationId,
    actorUserId,
  }: {
    bookingId: Booking["id"];
    organizationId: Organization["id"];
    actorUserId: User["id"] | null | undefined;
  }
): Promise<void> {
  const approvalSwitches = await tx.bookingSettings.findUnique({
    where: { organizationId },
    select: BOOKING_APPROVAL_SWITCHES_SELECT,
  });
  if (!isBookingApprovalEnabled(approvalSwitches)) return;

  const approvalRow = await tx.booking.findUnique({
    where: { id: bookingId, organizationId },
    select: { status: true, approvedAt: true },
  });
  if (!approvalRow) {
    throw new ShelfError({
      cause: null,
      message: "Booking not found",
      additionalData: { bookingId, organizationId },
      label,
      status: 404,
    });
  }
  if (approvalRow.status === BookingStatus.DRAFT) {
    if (
      actorUserId &&
      (await actorReservesAsRequest({
        actorUserId,
        organizationId,
        settings: approvalSwitches,
        client: tx,
      }))
    ) {
      throw new ShelfError({
        cause: null,
        title: "Approval required",
        message:
          "Reserve this booking first: your reservation is sent as a request, and an administrator or manager needs to approve it before the equipment can be checked out.",
        additionalData: { bookingId, status: approvalRow.status },
        label,
        status: 400,
        shouldBeCaptured: false,
      });
    }
    return;
  }

  assertBookingIsApproved({
    status: approvalRow.status,
    approvedAt: approvalRow.approvedAt ?? null,
    requireBookingApproval: true,
    bookingId,
  });
}

async function checkoutBookingWritesWithinTx(
  tx: any,
  {
    bookingId,
    organizationId,
    bookingStatus,
    bookingAssetIds,
    qtyTrackedBookingAssets,
    uniqueQtyTrackedAssetIds,
    dataToUpdate,
    kitIds,
    hasKits,
    from,
    to,
    checkedOutById,
    sourceLocations,
    hints,
    revealOtherBookings = false,
  }: {
    bookingId: Booking["id"];
    organizationId: Booking["organizationId"];
    hints?: ClientHint;
    revealOtherBookings?: boolean;
    bookingStatus: BookingStatus;
    bookingAssetIds: Asset["id"][];
    checkedOutById: string | null;
    qtyTrackedBookingAssets: Array<{
      quantity: number;
      asset: Pick<Asset, "id" | "title">;
    }>;
    uniqueQtyTrackedAssetIds: Asset["id"][];
    dataToUpdate: Prisma.BookingUpdateInput;
    kitIds: string[];
    hasKits: boolean;
    from: Booking["from"];
    to: Booking["to"];
    sourceLocations?: SourceLocationSubmission;
  }
): Promise<{ departedSlices: Array<{ id: string; assetId: string }> }> {
  if (bookingAssetIds.length === 0) {
    throw new ShelfError({
      cause: null,
      label,
      status: 400,
      shouldBeCaptured: false,
      message:
        "There's nothing to check out yet. Add or scan at least one item to this booking first.",
      additionalData: { bookingId },
    });
  }

  await assertRequestApprovedWithinTx(tx, {
    bookingId,
    organizationId,
    actorUserId: checkedOutById,
  });

  if (hasKits) {
    await assertKitsCheckoutable(tx, { kitIds, bookingId, organizationId });
  }

  const { departingSlices, checkoutTopUps } = await readFullCheckoutDepartures(
    tx,
    bookingId
  );

  if (uniqueQtyTrackedAssetIds.length > 0) {
    const insufficientQtyWarnings: string[] = [];

    const leavingNowByAsset = new Map<string, number>();
    const addLeaving = (assetId: string, units: number) =>
      leavingNowByAsset.set(
        assetId,
        (leavingNowByAsset.get(assetId) ?? 0) + units
      );
    for (const slice of departingSlices) {
      if (slice.assetKitId == null) addLeaving(slice.assetId, slice.quantity);
    }
    for (const topUp of checkoutTopUps) {
      if (topUp.assetKitId == null) addLeaving(topUp.assetId, topUp.residue);
    }

    for (const assetId of [...uniqueQtyTrackedAssetIds].sort()) {
      await lockAssetForQuantityUpdate(tx, assetId, organizationId);

      const { bookable, physicalAvailable } = await getAssetAvailability({
        assetId,
        organizationId,
        window: { from, to },
        excludeBookingId: bookingId,
        db: tx,
      });
      const requested = qtyTrackedBookingAssets
        .filter((ba) => ba.asset.id === assetId)
        .reduce((sum, ba) => sum + ba.quantity, 0);

      const leavingNow = leavingNowByAsset.get(assetId) ?? 0;
      const title =
        qtyTrackedBookingAssets.find((ba) => ba.asset.id === assetId)?.asset
          .title ?? "";
      if (leavingNow > physicalAvailable) {
        insufficientQtyWarnings.push(
          `"${title}": requested ${leavingNow}, only ${Math.max(
            0,
            physicalAvailable
          )} available right now`
        );
      } else if (requested > bookable) {
        insufficientQtyWarnings.push(
          `"${title}": requested ${requested}, only ${Math.max(
            0,
            bookable
          )} available in this window`
        );
      }
    }

    if (insufficientQtyWarnings.length > 0) {
      throw new ShelfError({
        cause: null,
        label,
        message: `Some quantity-tracked assets have insufficient availability:\n${insufficientQtyWarnings.join(
          "\n"
        )}\nPlease adjust quantities in the booking before checkout.`,
        shouldBeCaptured: false,
        status: 400,
      });
    }
  }

  if (bookingStatus === BookingStatus.DRAFT) {
    await assertOutstandingModelRequestsFit({
      bookingId,
      organizationId,
      from,
      to,
      action: "check out booking",
      tx,
      hints,
      userId: checkedOutById ?? undefined,
      revealOtherBookings,
    });
  }

  await tx.asset.updateMany({
    where: {
      id: { in: bookingAssetIds },
      organizationId,
    },
    data: { status: AssetStatus.CHECKED_OUT },
  });

  await recordCheckoutSourceLocations(tx, {
    organizationId,
    sliceIds: departingSlices.map((s: { id: string }) => s.id),
    submission: sourceLocations,
  });


  await tx.bookingAsset.updateMany({
    where: { id: { in: departingSlices.map((s: { id: string }) => s.id) } },
    data: {
      checkedOutAt: new Date(),
      checkedOutById,
      checkedInAt: null,
      checkedInById: null,
    },
  });

  const departingSliceIdsByQuantity = new Map<number, string[]>();
  for (const slice of departingSlices) {
    const ids = departingSliceIdsByQuantity.get(slice.quantity);
    if (ids) {
      ids.push(slice.id);
    } else {
      departingSliceIdsByQuantity.set(slice.quantity, [slice.id]);
    }
  }
  for (const [quantity, sliceIds] of departingSliceIdsByQuantity) {
    await tx.bookingAsset.updateMany({
      where: { id: { in: sliceIds } },
      data: { checkedOutQuantity: { increment: quantity } },
    });
  }

  if (checkoutTopUps.length > 0) {
    await tx.partialBookingCheckout.create({
      data: {
        bookingId,
        checkedOutById,
        assetIds: checkoutTopUps.map((t) => t.assetId),
        quantities: checkoutTopUps.map((t) => t.residue),
        bookingAssetIds: checkoutTopUps.map((t) => t.id),
        checkoutCount: checkoutTopUps.length,
      },
    });

    const departingSliceIds = new Set(
      departingSlices.map((s: { id: string }) => s.id)
    );

    const topUpSliceIdsByResidue = new Map<number, string[]>();
    for (const topUp of checkoutTopUps) {
      if (departingSliceIds.has(topUp.id)) continue;
      const ids = topUpSliceIdsByResidue.get(topUp.residue);
      if (ids) {
        ids.push(topUp.id);
      } else {
        topUpSliceIdsByResidue.set(topUp.residue, [topUp.id]);
      }
    }
    for (const [residue, sliceIds] of topUpSliceIdsByResidue) {
      await tx.bookingAsset.updateMany({
        where: { id: { in: sliceIds } },
        data: { checkedOutQuantity: { increment: residue } },
      });
    }
  }

  await tx.bookingAsset.updateMany({
    where: {
      bookingId,
      checkedOutAt: { not: null },
      checkedInAt: { not: null },
    },
    data: { checkedInAt: null, checkedInById: null },
  });

  await tx.booking.update({
    where: { id: bookingId },
    data: dataToUpdate,
    select: { id: true },
  });

  if (hasKits) {
    await tx.kit.updateMany({
      where: { id: { in: kitIds }, organizationId },
      data: { status: KitStatus.CHECKED_OUT },
    });
  }

  const departedSlices = new Map<string, { id: string; assetId: string }>();
  for (const slice of [...departingSlices, ...checkoutTopUps]) {
    departedSlices.set(slice.id, { id: slice.id, assetId: slice.assetId });
  }
  return { departedSlices: [...departedSlices.values()] };
}

const WHOLE_BOOKING_ASSET_LINES = {
  "checked out": (actor: string, bookingLink: string, methodClause: string) =>
    `${actor} checked out asset with ${bookingLink}${methodClause}.`,
  "checked in": (actor: string, bookingLink: string, methodClause: string) =>
    `${actor} checked in asset with ${bookingLink}${methodClause}.`,
  "completed check-in": (
    actor: string,
    bookingLink: string,
    methodClause: string
  ) =>
    `${actor} checked in the last items still out on ${bookingLink}${methodClause}, which completed the booking.`,
} as const;

async function createWholeBookingAssetNotes({
  line,
  booking,
  organizationId,
  userId,
  actor: wrappedActor,
  provenance,
  unscannedSliceIds,
  slices,
}: {
  line: keyof typeof WHOLE_BOOKING_ASSET_LINES;
  booking: { id: string; name: string };
  organizationId: string;
  userId: string;
  actor?: string;
  provenance?: BookingMethodProvenance;
  unscannedSliceIds?: ReadonlySet<string>;
  slices: ReadonlyArray<{ id: string; assetId: string }>;
}): Promise<void> {
  if (slices.length === 0) return;

  try {
    const sliceIdsByAssetId = new Map<string, string[]>();
    for (const slice of slices) {
      const sliceIds = sliceIdsByAssetId.get(slice.assetId);
      if (sliceIds) sliceIds.push(slice.id);
      else sliceIdsByAssetId.set(slice.assetId, [slice.id]);
    }

    const assetIdsByClause = new Map<string, string[]>();
    for (const [assetId, sliceIds] of sliceIdsByAssetId) {
      const assetProvenance =
        provenance && sliceIds.some((id) => unscannedSliceIds?.has(id))
          ? { ...provenance, method: null }
          : provenance;
      const clause = bookingMethodClause(assetProvenance, sliceIds);
      const assetIds = assetIdsByClause.get(clause);
      if (assetIds) assetIds.push(assetId);
      else assetIdsByClause.set(clause, [assetId]);
    }

    const actor =
      wrappedActor ??
      wrapUserLinkForNote({
        ...(await getUserByID(userId, {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            displayName: true,
          } satisfies Prisma.UserSelect,
        })),
        id: userId,
      });
    const bookingLink = wrapLinkForNote(
      `/bookings/${booking.id}`,
      booking.name
    );

    for (const [clause, assetIds] of assetIdsByClause) {
      await createNotes({
        content: WHOLE_BOOKING_ASSET_LINES[line](actor, bookingLink, clause),
        type: "UPDATE",
        userId,
        assetIds,
        organizationId,
      });
    }
  } catch (cause) {
    Logger.error(
      new ShelfError({
        cause,
        message: `Failed to write the "${line}" asset notes`,
        label,
        additionalData: { bookingId: booking.id, userId },
      })
    );
  }
}

async function runCheckoutSideEffects({
  bookingFound,
  userId,
  effectiveStatus,
  effectiveTo,
  hints,
  organizationId,
  isExpired,
  rescheduled,
  provenance,
  bookingSliceIds,
  departedSlices,
  unscannedSliceIds,
}: {
  bookingFound: BookingForEmail;
  userId?: string;
  effectiveStatus: BookingStatus;
  effectiveTo: Date | null | undefined;
  hints: ClientHint;
  organizationId: Booking["organizationId"];
  isExpired: boolean;
  rescheduled?: RescheduledDates | null;
  provenance?: BookingMethodProvenance;
  bookingSliceIds?: readonly BatchSliceId[];
  departedSlices: ReadonlyArray<{ id: string; assetId: string }>;
  unscannedSliceIds?: ReadonlySet<string>;
}) {
  if (userId) {
    await createStatusTransitionNote({
      bookingId: bookingFound.id,
      organizationId,
      fromStatus: bookingFound.status,
      toStatus: effectiveStatus,
      userId,
      custodianUserId: bookingFound.custodianUserId || undefined,
      methodClause: bookingMethodClause(
        provenance && unscannedSliceIds?.size
          ? { ...provenance, method: null }
          : provenance,
        bookingSliceIds
      ),
    });

    await createWholeBookingAssetNotes({
      line: "checked out",
      booking: bookingFound,
      organizationId,
      userId,
      provenance,
      unscannedSliceIds,
      slices: departedSlices,
    });
    if (rescheduled) {
      await recordRescheduledWindow({
        bookingId: bookingFound.id,
        organizationId,
        userId,
        dates: rescheduled,
      });
    }
  }

  await cancelScheduler(bookingFound);

  if (isExpired) {
    return bookingDb.findUniqueOrThrow({
      where: { id: bookingFound.id },
      include: { ...BOOKING_INCLUDE_FOR_EMAIL, bookingAssets: true },
    });
  }

  await scheduleCheckinReminderForBooking(
    { id: bookingFound.id, to: effectiveTo ?? null },
    hints,
    organizationId,
    userId
  );

  return bookingDb.findUniqueOrThrow({
    where: { id: bookingFound.id },
    include: { ...BOOKING_INCLUDE_FOR_EMAIL, bookingAssets: true },
  });
}

type CheckoutWindow = { from: Booking["from"]; to: Booking["to"] };

function applyRescheduledWindow(
  data: Prisma.BookingUpdateInput,
  window: { from: Date; to: Date } | null
) {
  if (!window) return;
  data.originalFrom = window.from;
  data.originalTo = window.to;
  data.from = window.from;
  data.to = window.to;
}

export function resolveExpiredCheckoutState({
  status,
  from,
  to,
  intentChoice,
  newEndDate,
  allowReschedule = true,
}: {
  status?: BookingStatus;
  from: Date | null;
  to: Date | null;
  intentChoice?: CheckoutIntentEnum;
  newEndDate?: Date | null;
  allowReschedule?: boolean;
}): {
  isExpired: boolean;
  rescheduledWindow: { from: Date; to: Date } | null;
} {
  const notExpired = { isExpired: false, rescheduledWindow: null };
  if (status !== undefined && status !== BookingStatus.RESERVED) {
    return notExpired;
  }
  if (!to || !isBookingExpired({ to })) return notExpired;

  if (intentChoice === CheckoutIntentEnum["without-adjusted-date"]) {
    return { isExpired: true, rescheduledWindow: null };
  }

  if (intentChoice === CheckoutIntentEnum["with-new-end-date"]) {
    if (!allowReschedule) {
      throw new ShelfError({
        cause: null,
        label,
        status: 400,
        shouldBeCaptured: false,
        title: "Check out the whole booking to pick a new end date",
        message:
          "A new end date applies to the whole booking. Use Check out on the booking page, or check these items out as overdue.",
        additionalData: { reason: "expired-reservation-checkout" },
      });
    }

    const newFrom = DateTime.now().startOf("minute").toJSDate();
    const plannedLengthMs = from
      ? Math.max(to.getTime() - from.getTime(), 0)
      : 0;
    const newTo = newEndDate ?? new Date(newFrom.getTime() + plannedLengthMs);

    if (newTo.getTime() <= newFrom.getTime()) {
      throw new ShelfError({
        cause: null,
        label,
        status: 400,
        shouldBeCaptured: false,
        title: "End date must be later",
        message: "The new end date has to be after the check-out time.",
        additionalData: { reason: "expired-reservation-checkout" },
      });
    }

    return {
      isExpired: false,
      rescheduledWindow: { from: newFrom, to: newTo },
    };
  }

  throw new ShelfError({
    cause: null,
    label,
    status: 400,
    shouldBeCaptured: false,
    title: "Reservation dates have passed",
    message:
      "This booking's reserved period has already ended. Reload the page, then check it out with a new end date or as overdue.",
    additionalData: { reason: "expired-reservation-checkout" },
  });
}

type RescheduledDates = {
  previous: { from: Date | null; to: Date | null };
  window: { from: Date; to: Date };
};

async function recordRescheduledWindow({
  bookingId,
  organizationId,
  userId,
  dates,
}: {
  bookingId: string;
  organizationId: string;
  userId: string;
  dates: RescheduledDates;
}) {
  const stamp = (date: Date | null) =>
    date ? `**${wrapDateForNote(date)}**` : "no date";
  try {
    const user = await getUserByID(userId, {
      select: { id: true, ...USER_NAME_SELECT } satisfies Prisma.UserSelect,
    });
    await createSystemBookingNote({
      bookingId,
      organizationId,
      content: `${wrapUserLinkForNote(
        user
      )} checked out an expired reservation with a new period: ${stamp(
        dates.previous.from
      )} to ${stamp(dates.previous.to)} became ${stamp(
        dates.window.from
      )} to ${stamp(dates.window.to)}.`,
    });
  } catch (err) {
    Logger.error(
      new ShelfError({
        cause: err,
        message: "Failed to write the rescheduled window's note",
        additionalData: { bookingId },
        label,
      })
    );
  }
}

export async function checkoutBooking({
  id,
  organizationId,
  intentChoice,
  newEndDate,
  hints,
  from,
  to,
  userId,
  provenance,
  sourceLocations,
  seesAllBookings = false,
}: Pick<Booking, "id" | "organizationId"> & {
  hints: ClientHint;
  seesAllBookings?: boolean;
  intentChoice?: CheckoutIntentEnum;
  newEndDate?: Date | null;
  from?: Date | null;
  to?: Date | null;
  userId?: string;
  provenance?: BookingMethodProvenance;
  sourceLocations?: SourceLocationSubmission;
}) {
  try {
    const previewWindow =
      to && intentChoice === CheckoutIntentEnum["with-new-end-date"]
        ? resolveExpiredCheckoutState({
            from: from ?? null,
            to,
            intentChoice,
            newEndDate,
          }).rescheduledWindow
        : null;
    const conflictFrom = previewWindow?.from ?? from;
    const conflictTo = previewWindow?.to ?? to;

    const bookingFound = await bookingDb
      .findUniqueOrThrow({
        where: { id, organizationId },
        include: {
          bookingAssets: {
            include: {
              asset: {
                include: {
                  bookingAssets: {
                    ...createBookingConflictConditions({
                      currentBookingId: id,
                      fromDate: conflictFrom,
                      toDate: conflictTo,
                    }),
                    select: {
                      id: true,
                      quantity: true,
                      booking: {
                        select: { id: true, status: true, name: true },
                      },
                    },
                  },
                  assetKits: { select: { kitId: true } },
                },
              },
            },
          },
          ...BOOKING_INCLUDE_FOR_EMAIL,
        },
      })
      .catch((cause) => {
        throw new ShelfError({
          cause,
          label,
          message:
            "Booking not found, are you sure it exists in current workspace?",
          shouldBeCaptured: !isNotFoundError(cause),
        });
      });

    assertBookingIsOpen({
      status: bookingFound.status,
      operation: "check out",
      bookingId: id,
    });

    const checkoutApprovalSettings = await db.bookingSettings.findUnique({
      where: { organizationId },
      select: BOOKING_APPROVAL_SWITCHES_SELECT,
    });
    assertBookingIsApproved({
      status: bookingFound.status,
      approvedAt: bookingFound.approvedAt,
      requireBookingApproval: isBookingApprovalEnabled(
        checkoutApprovalSettings
      ),
      bookingId: id,
    });

    const bookingFoundAssetIds = [
      ...new Set(bookingFound.bookingAssets.map((ba) => ba.asset.id)),
    ];
    if (bookingFoundAssetIds.length > 0) {
      await assertAssetsBelongToOrg({
        assetIds: bookingFoundAssetIds,
        organizationId,
      });
    }

    await assertAssetsAreNotArchived({
      assetIds: bookingFoundAssetIds,
      organizationId,
      fix: "remove-from-booking",
      actorUserId: userId,
    });

    const { isExpired, rescheduledWindow } = resolveExpiredCheckoutState({
      status: bookingFound.status,
      from: bookingFound.from,
      to: bookingFound.to,
      intentChoice,
      newEndDate,
    });
    if (previewWindow && !rescheduledWindow) {
      throw new ShelfError({
        cause: null,
        label,
        status: 400,
        shouldBeCaptured: false,
        message:
          "The booking changed while you were checking it out. Reload it and try again.",
      });
    }
    const checkoutWindow: CheckoutWindow = rescheduledWindow ?? {
      from: bookingFound.from,
      to: bookingFound.to,
    };

    if (conflictFrom && conflictTo && bookingFound.bookingAssets) {
      const conflictedAssets = bookingFound.bookingAssets
        .map((ba) => ba.asset)
        .filter((asset) => hasAssetBookingConflicts(asset, id));

      if (conflictedAssets.length > 0) {
        const conflictedAssetNames = conflictedAssets
          .slice(0, 3)
          .map((asset) => asset.title)
          .join(", ");
        const additionalCount =
          conflictedAssets.length > 3 ? conflictedAssets.length - 3 : 0;
        const additionalText =
          additionalCount > 0 ? ` and ${additionalCount} more` : "";

        throw new ShelfError({
          cause: null,
          label,
          title: "Booking conflict",
          message: `Cannot check out booking. Some assets are already booked or checked out: ${conflictedAssetNames}${additionalText}. Please remove conflicted assets and try again.`,
          shouldBeCaptured: false,
        });
      }
    }

    await assertKitsNotBookedElsewhere({
      slices: bookingFound.bookingAssets,
      bookingId: id,
      from: checkoutWindow.from,
      to: checkoutWindow.to,
      organizationId,
      action: "check out booking",
    });

    const assetsInCustody = bookingFound.bookingAssets
      .map((ba) => ba.asset)
      .filter(
        (asset) =>
          !isQuantityTracked(asset) && asset.status === AssetStatus.IN_CUSTODY
      );

    if (assetsInCustody.length > 0) {
      const assetNames = assetsInCustody
        .slice(0, 3)
        .map((asset) => asset.title)
        .join(", ");
      const additionalCount =
        assetsInCustody.length > 3 ? assetsInCustody.length - 3 : 0;
      const additionalText =
        additionalCount > 0 ? ` and ${additionalCount} more` : "";

      throw new ShelfError({
        cause: null,
        label,
        title: "Assets in custody",
        message: `Cannot check out booking. Some assets are currently in custody: ${assetNames}${additionalText}. Please release custody first or remove these assets from the booking.`,
        shouldBeCaptured: false,
      });
    }

    const qtyTrackedBookingAssets = bookingFound.bookingAssets.filter(
      (ba) => isQuantityTracked(ba.asset) && ba.assetKitId == null
    );

    const dataToUpdate: Prisma.BookingUpdateInput = {
      status: isExpired ? BookingStatus.OVERDUE : BookingStatus.ONGOING,
    };

    applyRescheduledWindow(dataToUpdate, rescheduledWindow);

    const kitIds = await getKitIdsToAcquire({
      slices: bookingFound.bookingAssets,
      organizationId,
    });
    const hasKits = kitIds.length > 0;

    const isEarlyCheckout = isBookingEarlyCheckout(bookingFound.from!);

    if (
      isEarlyCheckout &&
      intentChoice === CheckoutIntentEnum["with-adjusted-date"]
    ) {
      dataToUpdate.originalFrom = plannedStartToPreserve(bookingFound);

      const fromDateStr = DateTime.fromJSDate(new Date(), {
        zone: hints.timeZone,
      }).toFormat(DATE_TIME_FORMAT);

      dataToUpdate.from = DateTime.fromFormat(fromDateStr, DATE_TIME_FORMAT, {
        zone: hints.timeZone,
      }).toJSDate();
    }

    const uniqueQtyTrackedAssetIds = Array.from(
      new Set(qtyTrackedBookingAssets.map((ba) => ba.asset.id))
    );

    const uniqueCheckedOutAssetIds = Array.from(
      new Set(bookingFound.bookingAssets.map((ba) => ba.asset.id))
    );

    const checkedOutQtyByAssetId = new Map<string, number>();
    const checkedOutAssetById = new Map<
      string,
      { type: AssetType; unitOfMeasure: string | null }
    >();
    for (const ba of bookingFound.bookingAssets) {
      checkedOutQtyByAssetId.set(
        ba.asset.id,
        (checkedOutQtyByAssetId.get(ba.asset.id) ?? 0) + ba.quantity
      );
      checkedOutAssetById.set(ba.asset.id, {
        type: ba.asset.type,
        unitOfMeasure: ba.asset.unitOfMeasure,
      });
    }

    let departedSlices: Array<{ id: string; assetId: string }> = [];

    await db.$transaction(
      async (tx) => {
        const lockedStatus = await lockBookingForStatusCheck(
          tx,
          id,
          organizationId
        );
        assertBookingIsOpen({
          status: lockedStatus,
          operation: "check out",
          bookingId: id,
        });

        const asksForMoreTime =
          rescheduledWindow != null &&
          rescheduledWindow.to.getTime() > bookingFound.to.getTime();
        if (
          asksForMoreTime &&
          lockedStatus === BookingStatus.RESERVED &&
          (await applyRequestGrowthRule(tx, {
            bookingId: id,
            organizationId,
            actorUserId: userId,
          }))
        ) {
          throw requestGrowthRefusal({ bookingId: id, status: lockedStatus });
        }

        if (
          (isExpired || rescheduledWindow) &&
          lockedStatus !== BookingStatus.RESERVED
        ) {
          throw new ShelfError({
            cause: null,
            label,
            status: 400,
            shouldBeCaptured: false,
            message:
              "The booking changed while you were checking it out. Reload it and try again.",
          });
        }

        if (rescheduledWindow) {
          const namedIndividualAssets = bookingFound.bookingAssets
            .map((ba) => ba.asset)
            .filter((asset) => asset.type === AssetType.INDIVIDUAL);

          await assertOutstandingModelRequestsFit({
            bookingId: bookingFound.id,
            organizationId,
            from: rescheduledWindow.from,
            to: rescheduledWindow.to,
            action: "check out booking",
            alsoLockAssetModelIds: namedIndividualAssets
              .map((asset) => asset.assetModelId)
              .filter((assetModelId): assetModelId is string => !!assetModelId),
            tx,
            hints,
            userId,
            revealOtherBookings: seesAllBookings,
          });

          await assertModelUnitsNotReservedElsewhere({
            assets: namedIndividualAssets,
            bookingId: bookingFound.id,
            bookingStatus: lockedStatus,
            windowChanged: true,
            organizationId,
            from: rescheduledWindow.from,
            to: rescheduledWindow.to,
            tx,
            hints,
            userId,
            revealOtherBookings: seesAllBookings,
          });
        }

        ({ departedSlices } = await checkoutBookingWritesWithinTx(tx, {
          bookingId: bookingFound.id,
          bookingStatus: lockedStatus,
          organizationId,
          bookingAssetIds: bookingFound.bookingAssets.map((ba) => ba.asset.id),
          qtyTrackedBookingAssets,
          uniqueQtyTrackedAssetIds,
          dataToUpdate,
          kitIds,
          hasKits,
          from: checkoutWindow.from,
          to: checkoutWindow.to,
          checkedOutById: userId ?? null,
          sourceLocations,
          hints,
          revealOtherBookings: seesAllBookings,
        }));

        if (uniqueCheckedOutAssetIds.length > 0) {
          await recordEvents(
            uniqueCheckedOutAssetIds.map((assetId) => {
              const asset = checkedOutAssetById.get(assetId);
              const totalQty = checkedOutQtyByAssetId.get(assetId);
              return {
                organizationId,
                actorUserId: userId ?? null,
                action: "BOOKING_CHECKED_OUT" as const,
                entityType: "BOOKING" as const,
                entityId: bookingFound.id,
                bookingId: bookingFound.id,
                assetId,
                meta: {
                  ...(asset ? assetQtyMeta(asset, totalQty) : {}),
                  ...bookingMethodMeta(
                    provenance,
                    bookingFound.bookingAssets
                      .filter((ba) => ba.asset.id === assetId)
                      .map((ba) => ba.id)
                  ),
                },
              };
            }),
            tx
          );
        }

        if (rescheduledWindow) {
          await recordEvents(
            (["from", "to"] as const).map((field) => ({
              organizationId,
              actorUserId: userId ?? null,
              action: "BOOKING_DATES_CHANGED" as const,
              entityType: "BOOKING" as const,
              entityId: bookingFound.id,
              bookingId: bookingFound.id,
              field,
              fromValue: bookingFound[field]?.toISOString() ?? null,
              toValue: rescheduledWindow[field].toISOString(),
            })),
            tx
          );
        }
      },
      { timeout: 15000 }
    );

    const effectiveTo =
      (dataToUpdate.to as Date | undefined) ?? bookingFound.to;
    const effectiveStatus =
      (dataToUpdate.status as BookingStatus) ?? bookingFound.status;

    return await runCheckoutSideEffects({
      bookingFound,
      userId,
      effectiveStatus,
      effectiveTo,
      hints,
      organizationId,
      isExpired,
      rescheduled: rescheduledWindow
        ? {
            previous: { from: bookingFound.from, to: bookingFound.to },
            window: rescheduledWindow,
          }
        : null,
      provenance,
      bookingSliceIds: bookingFound.bookingAssets.map((ba) => ba.id),
      departedSlices,
    });
  } catch (cause) {
    throw new ShelfError({
      cause,
      label,
      message: isLikeShelfError(cause)
        ? cause.message
        : "Something went wrong while checking out booking.",
    });
  }
}

export async function fulfilModelRequestsAndCheckout({
  bookingId,
  organizationId,
  userId,
  assetIds,
  kitIds = [],
  kitSlices = [],
  checkoutIntentChoice,
  hints,
  from,
  to,
  provenance,
  sourceLocations,
  seesAllBookings = false,
}: {
  bookingId: Booking["id"];
  organizationId: Booking["organizationId"];
  userId: string;
  seesAllBookings?: boolean;
  assetIds: Asset["id"][];
  kitIds?: string[];
  kitSlices?: ScannedKitSliceSpec[];
  checkoutIntentChoice?: CheckoutIntentEnum;
  hints: ClientHint;
  from?: Date | null;
  to?: Date | null;
  provenance?: BookingMethodProvenance;
  sourceLocations?: SourceLocationSubmission;
}) {
  try {
    const conflictFrom = from;
    const conflictTo = to;

    const bookingFound = await bookingDb
      .findUniqueOrThrow({
        where: { id: bookingId, organizationId },
        include: {
          bookingAssets: {
            include: {
              asset: {
                include: {
                  bookingAssets: {
                    ...createBookingConflictConditions({
                      currentBookingId: bookingId,
                      fromDate: conflictFrom,
                      toDate: conflictTo,
                    }),
                    select: {
                      id: true,
                      quantity: true,
                      booking: {
                        select: { id: true, status: true, name: true },
                      },
                    },
                  },
                  assetKits: { select: { kitId: true } },
                },
              },
            },
          },
          ...BOOKING_INCLUDE_FOR_EMAIL,
        },
      })
      .catch((cause) => {
        throw new ShelfError({
          cause,
          label,
          message:
            "Booking not found, are you sure it exists in current workspace?",
        });
      });

    const { isExpired } = resolveExpiredCheckoutState({
      status: bookingFound.status,
      from: bookingFound.from,
      to: bookingFound.to,
      intentChoice: checkoutIntentChoice,
      allowReschedule: false,
    });

    if (conflictFrom && conflictTo && bookingFound.bookingAssets) {
      const conflictedAssets = bookingFound.bookingAssets
        .map((ba) => ba.asset)
        .filter((asset) => hasAssetBookingConflicts(asset, bookingId));

      if (conflictedAssets.length > 0) {
        const conflictedAssetNames = conflictedAssets
          .slice(0, 3)
          .map((asset) => asset.title)
          .join(", ");
        const additionalCount =
          conflictedAssets.length > 3 ? conflictedAssets.length - 3 : 0;
        const additionalText =
          additionalCount > 0 ? ` and ${additionalCount} more` : "";

        throw new ShelfError({
          cause: null,
          label,
          message: `Cannot check out booking. Some assets are already booked or checked out: ${conflictedAssetNames}${additionalText}. Please remove conflicted assets and try again.`,
        });
      }
    }

    await assertKitsNotBookedElsewhere({
      slices: bookingFound.bookingAssets,
      bookingId,
      from: bookingFound.from,
      to: bookingFound.to,
      organizationId,
      action: "check out booking",
    });

    const assetsInCustody = bookingFound.bookingAssets
      .map((ba) => ba.asset)
      .filter(
        (asset) =>
          !isQuantityTracked(asset) && asset.status === AssetStatus.IN_CUSTODY
      );

    if (assetsInCustody.length > 0) {
      const assetNames = assetsInCustody
        .slice(0, 3)
        .map((asset) => asset.title)
        .join(", ");
      const additionalCount =
        assetsInCustody.length > 3 ? assetsInCustody.length - 3 : 0;
      const additionalText =
        additionalCount > 0 ? ` and ${additionalCount} more` : "";

      throw new ShelfError({
        cause: null,
        label,
        title: "Assets in custody",
        message: `Cannot check out booking. Some assets are currently in custody: ${assetNames}${additionalText}. Please release custody first or remove these assets from the booking.`,
        shouldBeCaptured: false,
      });
    }

    const isEarlyCheckout = isBookingEarlyCheckout(bookingFound.from!);

    const dataToUpdate: Prisma.BookingUpdateInput = {
      status: isExpired ? BookingStatus.OVERDUE : BookingStatus.ONGOING,
    };

    if (
      isEarlyCheckout &&
      checkoutIntentChoice === CheckoutIntentEnum["with-adjusted-date"]
    ) {
      dataToUpdate.originalFrom = plannedStartToPreserve(bookingFound);

      const fromDateStr = DateTime.fromJSDate(new Date(), {
        zone: hints.timeZone,
      }).toFormat(DATE_TIME_FORMAT);

      dataToUpdate.from = DateTime.fromFormat(fromDateStr, DATE_TIME_FORMAT, {
        zone: hints.timeZone,
      }).toJSDate();
    }

    const preExistingKitIds = await getKitIdsToAcquire({
      slices: bookingFound.bookingAssets,
      organizationId,
    });

    let addedAssetIds: string[] = [];
    let claimedAssetIds: string[] = [];

    let unscannedSliceIds = new Set<string>();
    let departedSlices: Array<{ id: string; assetId: string }> = [];
    await db.$transaction(
      async (tx) => {
        const lockedStatus = await lockBookingForStatusCheck(
          tx,
          bookingId,
          organizationId
        );
        await assertRequestApprovedWithinTx(tx, {
          bookingId,
          organizationId,
          actorUserId: userId,
        });
        await lockModelsForOutstandingRequests(tx, {
          bookingId,
          organizationId,
        });
        await tx.$queryRaw`SELECT id FROM "BookingModelRequest" WHERE "bookingId" = ${bookingId} FOR UPDATE`;

        const scanResult = await addScannedAssetsToBookingWithinTx(tx, {
          assetIds,
          kitIds,
          kitSlices,
          bookingId,
          organizationId,
          userId,
          hints,
          revealOtherBookings: seesAllBookings,
        });
        if (scanResult.approvalCleared) {
          throw requestGrowthRefusal({ bookingId, status: lockedStatus });
        }
        addedAssetIds = scanResult.addedAssetIds;
        claimedAssetIds = scanResult.claimedAssetIds;

        const postScanBookingAssets = await tx.bookingAsset.findMany({
          where: { bookingId },
          select: {
            id: true,
            sourceKitId: true,
            quantity: true,
            assetKitId: true,
            asset: {
              select: {
                id: true,
                title: true,
                type: true,
                unitOfMeasure: true,
              },
            },
          },
        });

        const qtyTrackedBookingAssets = postScanBookingAssets.filter(
          (ba) => isQuantityTracked(ba.asset) && ba.assetKitId == null
        );
        const uniqueQtyTrackedAssetIds = Array.from(
          new Set(qtyTrackedBookingAssets.map((ba) => ba.asset.id))
        );
        const allBookingAssetIds = postScanBookingAssets.map(
          (ba) => ba.asset.id
        );

        const unionKitIds = Array.from(
          new Set([...preExistingKitIds, ...kitIds])
        );
        const hasKits = unionKitIds.length > 0;

        ({ departedSlices } = await checkoutBookingWritesWithinTx(tx, {
          bookingId,
          organizationId,
          bookingStatus: lockedStatus,
          bookingAssetIds: allBookingAssetIds,
          qtyTrackedBookingAssets,
          uniqueQtyTrackedAssetIds,
          dataToUpdate,
          kitIds: unionKitIds,
          hasKits,
          from: bookingFound.from,
          to: bookingFound.to,
          checkedOutById: userId ?? null,
          sourceLocations,
          hints,
          revealOtherBookings: seesAllBookings,
        }));

        if (allBookingAssetIds.length > 0) {
          const wasScanned = scannedRowPredicate({
            assetIds,
            kitSlices,
            kitIds,
            addedAssetIds,
            claimedAssetIds,
          });
          unscannedSliceIds = new Set(
            postScanBookingAssets
              .filter((ba) => !wasScanned(ba))
              .map((ba) => ba.id)
          );
          await recordEvents(
            postScanBookingAssets.map((ba) => ({
              organizationId,
              actorUserId: userId,
              action: "BOOKING_CHECKED_OUT" as const,
              entityType: "BOOKING" as const,
              entityId: bookingId,
              bookingId,
              assetId: ba.asset.id,
              meta: {
                ...assetQtyMeta(ba.asset, ba.quantity),
                ...bookingMethodMeta(
                  provenance && !wasScanned(ba)
                    ? { ...provenance, method: null }
                    : provenance,
                  [ba.id]
                ),
              },
            })),
            tx
          );
        }
      },
      { timeout: 15000 }
    );

    await createNotesForScannedAssetsAndKits({
      booking: { id: bookingFound.id, name: bookingFound.name },
      assetIds: addedAssetIds,
      kitIds,
      organizationId,
      userId,
    });

    const effectiveTo =
      (dataToUpdate.to as Date | undefined) ?? bookingFound.to;
    const effectiveStatus =
      (dataToUpdate.status as BookingStatus) ?? bookingFound.status;

    return await runCheckoutSideEffects({
      bookingFound,
      userId,
      effectiveStatus,
      effectiveTo,
      hints,
      organizationId,
      isExpired,
      provenance,
      unscannedSliceIds,
      departedSlices,
    });
  } catch (cause) {
    throw new ShelfError({
      cause,
      label,
      message: isLikeShelfError(cause)
        ? cause.message
        : "Something went wrong while fulfilling reservations and checking out.",
      additionalData: {
        bookingId,
        organizationId,
        userId,
        assetIds,
        kitIds,
      },
    });
  }
}

const CHECKIN_DISPOSITION_CATEGORIES = [
  "RETURN",
  "CONSUME",
  "LOSS",
  "DAMAGE",
] as const;

function isCheckinDispositionCategory(
  category: string
): category is (typeof CHECKIN_DISPOSITION_CATEGORIES)[number] {
  return (CHECKIN_DISPOSITION_CATEGORIES as readonly string[]).includes(
    category
  );
}

const CATEGORY_FIELD = {
  RETURN: "returned",
  CONSUME: "consumed",
  LOSS: "lost",
  DAMAGE: "damaged",
} as const satisfies Record<
  (typeof CHECKIN_DISPOSITION_CATEGORIES)[number],
  keyof DispositionCategoryBreakdown
>;

export { attributeDispositionsByBookingAsset };

export type DispositionCategoryBreakdown = {
  returned: number;
  consumed: number;
  lost: number;
  damaged: number;
};

export function attributeCategorizedDispositionsByBookingAsset(args: {
  bookingAssetRows: Array<{
    id: string;
    quantity: number;
    assetKitId: string | null;
  }>;
  consumptionLogs: Array<{
    bookingAssetId: string | null;
    category: "RETURN" | "CONSUME" | "LOSS" | "DAMAGE";
    quantity: number;
  }>;
}): Map<string, DispositionCategoryBreakdown> {
  const { bookingAssetRows, consumptionLogs } = args;

  const breakdown = new Map<string, DispositionCategoryBreakdown>();
  const runningTotal = new Map<string, number>();
  for (const row of bookingAssetRows) {
    breakdown.set(row.id, { returned: 0, consumed: 0, lost: 0, damaged: 0 });
    runningTotal.set(row.id, 0);
  }

  const legacyByCategory = new Map<string, number>();
  for (const log of consumptionLogs) {
    if (log.bookingAssetId && breakdown.has(log.bookingAssetId)) {
      const b = breakdown.get(log.bookingAssetId)!;
      b[CATEGORY_FIELD[log.category]] += log.quantity ?? 0;
      runningTotal.set(
        log.bookingAssetId,
        (runningTotal.get(log.bookingAssetId) ?? 0) + (log.quantity ?? 0)
      );
    } else {
      legacyByCategory.set(
        log.category,
        (legacyByCategory.get(log.category) ?? 0) + (log.quantity ?? 0)
      );
    }
  }

  const ordered = [...bookingAssetRows].sort((a, b) => {
    const aIsKit = a.assetKitId != null;
    const bIsKit = b.assetKitId != null;
    if (aIsKit !== bIsKit) return aIsKit ? 1 : -1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  for (const category of ["RETURN", "CONSUME", "LOSS", "DAMAGE"] as const) {
    let pool = legacyByCategory.get(category) ?? 0;
    if (pool === 0) continue;
    for (const row of ordered) {
      if (pool === 0) break;
      const used = runningTotal.get(row.id) ?? 0;
      const capacity = Math.max(0, row.quantity - used);
      if (capacity === 0) continue;
      const take = Math.min(capacity, pool);
      breakdown.get(row.id)![CATEGORY_FIELD[category]] += take;
      runningTotal.set(row.id, used + take);
      pool -= take;
    }
  }

  return breakdown;
}

type CheckinDispositionCategory =
  (typeof CHECKIN_DISPOSITION_CATEGORIES)[number];

export function spreadSessionDispositionsOverSlices(args: {
  slices: Array<{
    id: string;
    assetKitId: string | null;
    booked: number;
    owed: number;
  }>;
  priorLogs: Array<{ bookingAssetId: string | null; quantity: number }>;
  sessionLogs: Array<{
    bookingAssetId: string | null;
    category: CheckinDispositionCategory;
    quantity: number;
  }>;
}): Map<string, DispositionCategoryBreakdown> {
  const { slices, priorLogs, sessionLogs } = args;

  const rowsHolding = (capacity: (slice: (typeof slices)[number]) => number) =>
    slices.map((slice) => ({
      id: slice.id,
      assetKitId: slice.assetKitId,
      quantity: Math.max(0, capacity(slice)),
    }));
  const total = (breakdown?: DispositionCategoryBreakdown) =>
    breakdown
      ? breakdown.returned +
        breakdown.consumed +
        breakdown.lost +
        breakdown.damaged
      : 0;

  const priorOnOwed = attributeDispositionsByBookingAsset({
    bookingAssetRows: rowsHolding((slice) => slice.owed),
    consumptionLogs: priorLogs,
  });
  const firstPass = attributeCategorizedDispositionsByBookingAsset({
    bookingAssetRows: rowsHolding(
      (slice) => slice.owed - (priorOnOwed.get(slice.id) ?? 0)
    ),
    consumptionLogs: sessionLogs,
  });

  const leftover: typeof sessionLogs = [];
  for (const category of CHECKIN_DISPOSITION_CATEGORIES) {
    const requested = sessionLogs
      .filter((log) => log.category === category)
      .reduce((sum, log) => sum + log.quantity, 0);
    const placed = [...firstPass.values()].reduce(
      (sum, breakdown) => sum + breakdown[CATEGORY_FIELD[category]],
      0
    );
    if (requested > placed) {
      leftover.push({
        bookingAssetId: null,
        category,
        quantity: requested - placed,
      });
    }
  }
  if (leftover.length === 0) return firstPass;

  const bookedIfSentOut = (slice: (typeof slices)[number]) =>
    slice.owed > 0 ? slice.booked : 0;
  const priorOnBooked = attributeDispositionsByBookingAsset({
    bookingAssetRows: rowsHolding(bookedIfSentOut),
    consumptionLogs: priorLogs,
  });
  const secondPass = attributeCategorizedDispositionsByBookingAsset({
    bookingAssetRows: rowsHolding(
      (slice) =>
        bookedIfSentOut(slice) -
        (priorOnBooked.get(slice.id) ?? 0) -
        total(firstPass.get(slice.id))
    ),
    consumptionLogs: leftover,
  });

  const spread = new Map<string, DispositionCategoryBreakdown>();
  for (const slice of slices) {
    const first = firstPass.get(slice.id);
    const second = secondPass.get(slice.id);
    spread.set(slice.id, {
      returned: (first?.returned ?? 0) + (second?.returned ?? 0),
      consumed: (first?.consumed ?? 0) + (second?.consumed ?? 0),
      lost: (first?.lost ?? 0) + (second?.lost ?? 0),
      damaged: (first?.damaged ?? 0) + (second?.damaged ?? 0),
    });
  }
  return spread;
}

export async function computeBookingAssetRemaining(
  tx: BookingCheckinRemainingClient,
  bookingId: Booking["id"],
  assetId: Asset["id"]
): Promise<number> {
  const { byAsset } = await computeBookingCheckinRemaining(tx, bookingId, [
    assetId,
  ]);
  return byAsset.get(assetId) ?? 0;
}

type BookingCheckinRemainingClient = Pick<
  ExtendedPrismaClient,
  "bookingAsset" | "consumptionLog"
>;

export type BookingCheckinRemaining = {
  byAsset: Map<string, number>;
  bySlice: Map<string, number>;
};

export async function computeBookingCheckinRemaining(
  tx: BookingCheckinRemainingClient,
  bookingId: Booking["id"],
  assetIds: Asset["id"][]
): Promise<BookingCheckinRemaining> {
  const ids = [...new Set(assetIds)];
  const byAsset = new Map<string, number>();
  const bySlice = new Map<string, number>();
  if (ids.length === 0) return { byAsset, bySlice };

  const [slices, loggedGroups] = (await Promise.all([
    tx.bookingAsset.findMany({
      where: { bookingId, assetId: { in: ids } },
      select: { id: true, assetId: true, quantity: true },
    }),
    tx.consumptionLog.groupBy({
      by: ["assetId", "bookingAssetId"],
      where: {
        bookingId,
        assetId: { in: ids },
        category: { in: [...CHECKIN_DISPOSITION_CATEGORIES] },
      },
      _sum: { quantity: true },
    }),
  ])) as [
    Array<{ id: string; assetId: string; quantity: number | null }>,
    Array<{
      assetId: string;
      bookingAssetId: string | null;
      _sum: { quantity: number | null } | null;
    }>,
  ];

  const loggedByAsset = new Map<string, number>();
  const loggedBySlice = new Map<string, number>();
  for (const group of loggedGroups) {
    const quantity = group._sum?.quantity ?? 0;
    loggedByAsset.set(
      group.assetId,
      (loggedByAsset.get(group.assetId) ?? 0) + quantity
    );
    if (group.bookingAssetId) {
      loggedBySlice.set(
        group.bookingAssetId,
        (loggedBySlice.get(group.bookingAssetId) ?? 0) + quantity
      );
    }
  }

  const bookedByAsset = new Map<string, number>();
  for (const slice of slices) {
    const booked = slice.quantity ?? 0;
    bookedByAsset.set(
      slice.assetId,
      (bookedByAsset.get(slice.assetId) ?? 0) + booked
    );
    bySlice.set(
      slice.id,
      Math.max(0, booked - (loggedBySlice.get(slice.id) ?? 0))
    );
  }
  for (const assetId of ids) {
    byAsset.set(
      assetId,
      Math.max(
        0,
        (bookedByAsset.get(assetId) ?? 0) - (loggedByAsset.get(assetId) ?? 0)
      )
    );
  }
  return { byAsset, bySlice };
}

type CheckoutRemainingTxClient = Pick<
  ExtendedPrismaClient,
  "bookingAsset" | "partialBookingCheckout" | "booking"
>;

export async function computeBookingAssetsRemainingToCheckOut(
  tx: CheckoutRemainingTxClient,
  bookingId: Booking["id"],
  assetIds: Asset["id"][]
): Promise<Map<string, number>> {
  const uniqueAssetIds = [...new Set(assetIds)];
  const remainingByAsset = new Map<string, number>();
  if (uniqueAssetIds.length === 0) {
    return remainingByAsset;
  }

  const requestedSet = new Set(uniqueAssetIds);

  const [pivots, sessions, booking] = await Promise.all([
    tx.bookingAsset.findMany({
      where: { bookingId, assetId: { in: uniqueAssetIds } },
      select: {
        id: true,
        assetId: true,
        quantity: true,
        assetKitId: true,
        checkedOutAt: true,
        checkedInAt: true,
      },
    }),
    tx.partialBookingCheckout.findMany({
      where: { bookingId },
      select: { assetIds: true, quantities: true, bookingAssetIds: true },
    }),
    tx.booking.findUnique({
      where: { id: bookingId },
      select: { status: true },
    }),
  ]);

  type PivotSlice = {
    id: string;
    quantity: number;
    assetKitId: string | null;
    checkedOutAt: Date | null;
    checkedInAt: Date | null;
  };
  const bookedByAsset = new Map<string, number>();
  const slicesByAsset = new Map<string, PivotSlice[]>();
  const pivotRows = pivots as Array<{
    id?: string;
    assetId?: string;
    quantity: number;
    assetKitId?: string | null;
    checkedOutAt?: Date | null;
    checkedInAt?: Date | null;
  }>;
  pivotRows.forEach((p, index) => {
    const assetId =
      uniqueAssetIds.length === 1 ? uniqueAssetIds[0] : p.assetId ?? "";
    bookedByAsset.set(
      assetId,
      (bookedByAsset.get(assetId) ?? 0) + (p.quantity ?? 0)
    );
    const list = slicesByAsset.get(assetId) ?? [];
    list.push({
      id: p.id ?? `${assetId}:${index}`,
      quantity: p.quantity ?? 0,
      assetKitId: p.assetKitId ?? null,
      checkedOutAt: p.checkedOutAt ?? null,
      checkedInAt: p.checkedInAt ?? null,
    });
    slicesByAsset.set(assetId, list);
  });

  const sessionsArr = sessions as Array<{
    assetIds: string[];
    quantities: number[];
    bookingAssetIds: string[];
  }>;
  const bookingStatus = (booking as { status: BookingStatus } | null)?.status;
  const isActiveBooking =
    bookingStatus === BookingStatus.ONGOING ||
    bookingStatus === BookingStatus.OVERDUE;

  const logsByAsset = checkoutSessionsToLogsByAsset(sessionsArr, (id) =>
    requestedSet.has(id)
  );

  for (const assetId of uniqueAssetIds) {
    const booked = bookedByAsset.get(assetId) ?? 0;
    const checkoutClaims = logsByAsset.get(assetId) ?? [];
    const claimed = checkoutClaims.reduce((sum, log) => sum + log.quantity, 0);

    let sliceTotal = 0;
    for (const units of computeSlicesRemainingToCheckOut({
      slices: slicesByAsset.get(assetId) ?? [],
      checkoutClaims,
      isActiveBooking,
    }).values()) {
      sliceTotal += units;
    }

    remainingByAsset.set(
      assetId,
      Math.min(sliceTotal, Math.max(0, booked - claimed))
    );
  }

  return remainingByAsset;
}

export async function computeBookingAssetRemainingToCheckOut(
  tx: any,
  bookingId: Booking["id"],
  assetId: Asset["id"]
): Promise<number> {
  const remainingByAsset = await computeBookingAssetsRemainingToCheckOut(
    tx,
    bookingId,
    [assetId]
  );
  return remainingByAsset.get(assetId) ?? 0;
}

export async function computeBookingAssetSliceRemainingToCheckOut(
  tx: any,
  bookingId: Booking["id"],
  bookingAssetId: string
): Promise<number> {
  const remainingBySlice = await computeBookingAssetsSliceRemainingToCheckOut(
    tx,
    bookingId,
    [bookingAssetId]
  );
  return remainingBySlice.get(bookingAssetId) ?? 0;
}

export async function computeBookingAssetsSliceRemainingToCheckOut(
  tx: CheckoutRemainingTxClient,
  bookingId: Booking["id"],
  bookingAssetIds: string[]
): Promise<Map<string, number>> {
  const uniqueSliceIds = [...new Set(bookingAssetIds)];
  const remainingBySlice = new Map<string, number>();
  for (const sliceId of uniqueSliceIds) {
    remainingBySlice.set(sliceId, 0);
  }
  if (uniqueSliceIds.length === 0) {
    return remainingBySlice;
  }

  const requestedRows = (await tx.bookingAsset.findMany({
    where: { bookingId, id: { in: uniqueSliceIds } },
    select: {
      id: true,
      assetId: true,
      quantity: true,
      assetKitId: true,
      checkedOutAt: true,
      checkedInAt: true,
    },
  })) as Array<{
    id: string;
    assetId: string;
    quantity: number;
    assetKitId: string | null;
    checkedOutAt?: Date | null;
    checkedInAt?: Date | null;
  }>;

  const requestedSet = new Set(uniqueSliceIds);
  const requestedById = new Map<
    string,
    {
      assetId: string;
      quantity: number;
      assetKitId: string | null;
      checkedOutAt: Date | null;
      checkedInAt: Date | null;
    }
  >();
  const involvedAssetIds = new Set<string>();
  for (const row of requestedRows) {
    if (!requestedSet.has(row.id)) continue;
    requestedById.set(row.id, {
      assetId: row.assetId,
      quantity: row.quantity,
      assetKitId: row.assetKitId,
      checkedOutAt: row.checkedOutAt ?? null,
      checkedInAt: row.checkedInAt ?? null,
    });
    involvedAssetIds.add(row.assetId);
  }
  if (involvedAssetIds.size === 0) {
    return remainingBySlice;
  }

  const involvedAssetIdList = [...involvedAssetIds];

  const [allSlices, sessions, booking] = await Promise.all([
    tx.bookingAsset.findMany({
      where: { bookingId, assetId: { in: involvedAssetIdList } },
      select: {
        id: true,
        assetId: true,
        quantity: true,
        assetKitId: true,
        checkedOutAt: true,
        checkedInAt: true,
      },
    }),
    tx.partialBookingCheckout.findMany({
      where: { bookingId },
      select: { assetIds: true, quantities: true, bookingAssetIds: true },
    }),
    tx.booking.findUnique({
      where: { id: bookingId },
      select: { status: true },
    }),
  ]);

  const sessionsArr = sessions as Array<{
    assetIds: string[];
    quantities: number[];
    bookingAssetIds: string[];
  }>;

  const bookingStatus = (booking as { status: BookingStatus } | null)?.status;
  const isActiveBooking =
    bookingStatus === BookingStatus.ONGOING ||
    bookingStatus === BookingStatus.OVERDUE;

  const slicesByAsset = new Map<
    string,
    Array<{
      id: string;
      quantity: number;
      assetKitId: string | null;
      checkedOutAt: Date | null;
      checkedInAt: Date | null;
    }>
  >();
  for (const row of allSlices as Array<{
    id: string;
    assetId: string;
    quantity: number;
    assetKitId: string | null;
    checkedOutAt?: Date | null;
    checkedInAt?: Date | null;
  }>) {
    const entry = {
      id: row.id,
      quantity: row.quantity,
      assetKitId: row.assetKitId,
      checkedOutAt: row.checkedOutAt ?? null,
      checkedInAt: row.checkedInAt ?? null,
    };
    const list = slicesByAsset.get(row.assetId);
    if (list) {
      list.push(entry);
    } else {
      slicesByAsset.set(row.assetId, [entry]);
    }
  }

  const logsByAsset = checkoutSessionsToLogsByAsset(sessionsArr, (id) =>
    involvedAssetIds.has(id)
  );

  const remainingBySliceId = new Map<string, number>();
  for (const assetId of involvedAssetIdList) {
    for (const [sliceId, units] of computeSlicesRemainingToCheckOut({
      slices: slicesByAsset.get(assetId) ?? [],
      checkoutClaims: logsByAsset.get(assetId) ?? [],
      isActiveBooking,
    })) {
      remainingBySliceId.set(sliceId, units);
    }
  }

  for (const sliceId of uniqueSliceIds) {
    const requested = requestedById.get(sliceId);
    if (!requested) continue;
    remainingBySlice.set(
      sliceId,
      remainingBySliceId.get(sliceId) ??
        computeSlicesRemainingToCheckOut({
          slices: [{ id: sliceId, ...requested }],
          checkoutClaims: logsByAsset.get(requested.assetId) ?? [],
          isActiveBooking,
        }).get(sliceId) ??
        0
    );
  }

  return remainingBySlice;
}

function nameList(assets: { title: string }[]): string {
  return `${assets
    .slice(0, 3)
    .map((a) => a.title)
    .join(", ")}${assets.length > 3 ? ` and ${assets.length - 3} more` : ""}`;
}

export async function isBookingFullyCheckedIn(
  tx: any,
  bookingId: Booking["id"]
): Promise<boolean> {
  const [bookingAssets, partialCheckins, partialCheckouts] = await Promise.all([
    tx.bookingAsset.findMany({
      where: { bookingId },
      select: {
        id: true,
        assetId: true,
        quantity: true,
        assetKitId: true,
        checkedOutAt: true,
        checkedInAt: true,
        checkedOutQuantity: true,
        asset: { select: { id: true, type: true } },
      },
    }),
    tx.partialBookingCheckin.findMany({
      where: { bookingId },
      select: { assetIds: true, checkinTimestamp: true },
    }),
    tx.partialBookingCheckout.findMany({
      where: { bookingId },
      select: {
        assetIds: true,
        quantities: true,
        bookingAssetIds: true,
        checkoutTimestamp: true,
      },
    }),
  ]);

  if (bookingAssets.length === 0) {
    return true;
  }

  const isIndividualSliceOutstanding = makeIsIndividualSliceOutstanding({
    checkinSessions: partialCheckins as Array<{
      assetIds: string[];
      checkinTimestamp: Date | null;
    }>,
    checkoutSessions: partialCheckouts as Array<{
      assetIds: string[];
      checkoutTimestamp: Date | null;
    }>,
  });

  type SliceRow = {
    id: string;
    assetId: string;
    quantity: number;
    assetKitId: string | null;
    checkedOutAt: Date | null;
    checkedInAt: Date | null;
    checkedOutQuantity: number | null;
    asset: { id: string; type: AssetType } | null;
  };
  const slices = bookingAssets as SliceRow[];

  const dispatchedUnitsTotalByAsset = computeDispatchedUnitsTotalByAsset({
    slices,
    checkoutSessions: partialCheckouts as Array<{
      assetIds: string[];
      quantities: number[];
      bookingAssetIds: string[];
    }>,
  });

  const qtyAssetIdsEvaluated = new Set<string>();

  for (const ba of slices) {
    const isQtyTrackedAsset = ba.asset?.type === AssetType.QUANTITY_TRACKED;

    if (!isQtyTrackedAsset) {
      if (isIndividualSliceOutstanding(ba)) return false;
      continue;
    }

    if (qtyAssetIdsEvaluated.has(ba.assetId)) continue;
    qtyAssetIdsEvaluated.add(ba.assetId);

    const obligatedUnits = dispatchedUnitsTotalByAsset.get(ba.assetId) ?? 0;
    if (obligatedUnits === 0) {
      continue;
    }

    const reconciledSum = await tx.consumptionLog.aggregate({
      where: {
        assetId: ba.assetId,
        bookingId,
        category: { in: CHECKIN_DISPOSITION_CATEGORIES },
      },
      _sum: { quantity: true },
    });
    const reconciledUnits =
      (reconciledSum as { _sum?: { quantity: number | null } })._sum
        ?.quantity ?? 0;
    if (obligatedUnits - reconciledUnits > 0) return false;
  }

  return true;
}

async function notifyLowStockForDecrementedAssets({
  summaries,
  organizationId,
  bookingId,
  userId,
  context,
}: {
  summaries: Array<{
    assetId: string;
    consumed: number;
    lost: number;
    damaged: number;
  }>;
  organizationId: string;
  bookingId: string;
  userId?: string;
  context: string;
}): Promise<void> {
  const decrementedAssetIds = [
    ...new Set(
      summaries
        .filter((s) => s.consumed + s.lost + s.damaged > 0)
        .map((s) => s.assetId)
    ),
  ];

  for (const assetId of decrementedAssetIds) {
    try {
      await checkAndNotifyLowStock({ assetId, userId, organizationId });
    } catch (lowStockError) {
      Logger.error(
        new ShelfError({
          cause: lowStockError,
          message: `Failed to run low-stock check after ${context}`,
          label,
          additionalData: { assetId, bookingId, organizationId },
        })
      );
    }
  }
}

async function noteKitUnitsDestroyedAtCheckin({
  result,
  booking,
  userId,
  organizationId,
}: {
  result: DestroyedKitUnitsResult;
  booking: { id: string; name: string };
  userId: string;
  organizationId: string;
}) {
  if (
    result.emptiedMemberships.length === 0 &&
    result.shrunkMemberships.length === 0 &&
    result.detachmentImpact.length === 0
  ) {
    return;
  }

  try {
    const user = await getUserByID(userId, {
      select: {
        id: true,
        firstName: true,
        lastName: true,
        displayName: true,
      } satisfies Prisma.UserSelect,
    });
    const actor = { ...user, id: userId };
    const actorLink = wrapUserLinkForNote(actor);
    const bookingLink = wrapLinkForNote(
      `/bookings/${booking.id}`,
      booking.name
    );

    const unitCount = (membership: EmptiedKitMembership, units: number) =>
      formatUnitCount(
        { type: membership.assetType, unitOfMeasure: membership.unitOfMeasure },
        units
      ) ?? String(units);
    const kitLinkFor = (membership: EmptiedKitMembership) =>
      wrapKitsWithDataForNote(
        { id: membership.kitId, name: membership.kitName.trim() },
        "removed"
      );

    for (const membership of result.emptiedMemberships) {
      await createNotes({
        content: `${actorLink} checked in ${bookingLink}. The last **${unitCount(
          membership,
          membership.quantity
        )}** in ${kitLinkFor(
          membership
        )} were not returned, so the asset is no longer part of the kit.`,
        type: "UPDATE",
        userId,
        assetIds: [membership.assetId],
        organizationId,
      });
    }

    for (const membership of result.shrunkMemberships) {
      await createNotes({
        content: `${actorLink} checked in ${bookingLink}. **${unitCount(
          membership,
          membership.quantity
        )}** in ${kitLinkFor(
          membership
        )} were not returned, so the kit now holds **${unitCount(
          membership,
          membership.remainingInKit
        )}**.`,
        type: "UPDATE",
        userId,
        assetIds: [membership.assetId],
        organizationId,
      });
    }

    await emitAssetKitDetachmentNotes({
      impact: result.detachmentImpact.filter(
        (row) => row.bookingId !== booking.id
      ),
      actor,
      organizationId,
    });
  } catch (cause) {
    Logger.error(
      new ShelfError({
        cause,
        message:
          "Failed to write the notes for kit units destroyed at check-in",
        label,
        additionalData: { userId, bookingId: booking.id },
      })
    );
  }
}

export async function checkinBooking({
  id,
  organizationId,
  hints,
  intentChoice,
  userId,
  specificAssetIds,
  checkins,
  provenance,
  completesPartialCheckin = false,
}: Pick<Booking, "id" | "organizationId"> & {
  hints: ClientHint;
  intentChoice?: CheckinIntentEnum;
  userId?: string;
  completesPartialCheckin?: boolean;
  provenance?: BookingMethodProvenance;
  specificAssetIds?: string[];
  checkins?: CheckinDispositionInput[];
}) {
  try {
    const bookingFound = await bookingDb
      .findUniqueOrThrow({
        where: { id, organizationId },
        include: {
          bookingAssets: {
            select: {
              id: true,
              assetId: true,
              quantity: true,
              assetKitId: true,
              sourceKitId: true,
              checkedOutAt: true,
              checkedOutQuantity: true,
              checkedInAt: true,
              sourceLocationId: true,
              asset: {
                select: {
                  id: true,
                  type: true,
                  unitOfMeasure: true,
                  consumptionType: true,
                  title: true,
                  assetKits: { select: { kitId: true } },
                  status: true,
                  bookingAssets: {
                    select: {
                      booking: {
                        select: { id: true, status: true },
                      },
                    },
                    where: {
                      booking: {
                        status: {
                          in: [BookingStatus.ONGOING, BookingStatus.OVERDUE],
                        },
                      },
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
          status: 404,
          label,
          message:
            "Booking not found, are you sure it exists in current workspace?",
          shouldBeCaptured: !isNotFoundError(cause),
        });
      });

    assertBookingIsCheckinable({ status: bookingFound.status, bookingId: id });

    const dataToUpdate: Prisma.BookingUpdateInput = {
      status: BookingStatus.COMPLETE,
    };

    const bookingFoundAssets = bookingFound.bookingAssets.map((ba) => ba.asset);

    const kitIdsBySliceId = await getKitIdsToAcquireBySlice({
      slices: bookingFound.bookingAssets,
      organizationId,
    });
    const kitIds = [
      ...new Set([...kitIdsBySliceId.values()].flatMap((ids) => [...ids])),
    ];

    const isEarlyCheckin = isBookingEarlyCheckin(bookingFound.to!);

    if (
      isEarlyCheckin &&
      intentChoice === CheckinIntentEnum["with-adjusted-date"]
    ) {
      dataToUpdate.originalTo = plannedEndToPreserve(bookingFound);

      const toDateStr = DateTime.fromJSDate(new Date(), {
        zone: hints.timeZone,
      }).toFormat(DATE_TIME_FORMAT);

      dataToUpdate.to = DateTime.fromFormat(toDateStr, DATE_TIME_FORMAT, {
        zone: hints.timeZone,
      }).toJSDate();
    }

    if (bookingFound.status === BookingStatus.OVERDUE) {
      dataToUpdate.originalTo = plannedEndToPreserve(bookingFound);

      const toDateStr = DateTime.fromJSDate(new Date(), {
        zone: hints.timeZone,
      }).toFormat(DATE_TIME_FORMAT);

      dataToUpdate.to = DateTime.fromFormat(toDateStr, DATE_TIME_FORMAT, {
        zone: hints.timeZone,
      }).toJSDate();
    }

    const linkedActiveBookingIds = new Set<string>();
    bookingFoundAssets.forEach((asset) => {
      (asset.bookingAssets ?? []).forEach((ba) => {
        const linkedBooking = ba.booking;
        if (
          linkedBooking.id !== bookingFound.id &&
          (linkedBooking.status === BookingStatus.ONGOING ||
            linkedBooking.status === BookingStatus.OVERDUE)
        ) {
          linkedActiveBookingIds.add(linkedBooking.id);
        }
      });
    });

    const partialCheckinsForLinkedBookings =
      linkedActiveBookingIds.size > 0
        ? await db.partialBookingCheckin.findMany({
            where: {
              bookingId: { in: Array.from(linkedActiveBookingIds) },
            },
            select: { bookingId: true, assetIds: true },
          })
        : [];

    const partiallyCheckedInAssetsByBooking = new Map<string, Set<string>>();
    partialCheckinsForLinkedBookings.forEach((checkin) => {
      if (!partiallyCheckedInAssetsByBooking.has(checkin.bookingId)) {
        partiallyCheckedInAssetsByBooking.set(checkin.bookingId, new Set());
      }
      checkin.assetIds.forEach((assetId) => {
        partiallyCheckedInAssetsByBooking.get(checkin.bookingId)!.add(assetId);
      });
    });

    const assetsToCheckin = bookingFoundAssets
      .filter((asset) => {
        if (asset.status !== AssetStatus.CHECKED_OUT) {
          return false;
        }

        const hasActiveBookingConflict = (asset.bookingAssets ?? []).some(
          (ba) => {
            const linkedBooking = ba.booking;
            if (
              linkedBooking.id === bookingFound.id ||
              (linkedBooking.status !== BookingStatus.ONGOING &&
                linkedBooking.status !== BookingStatus.OVERDUE)
            ) {
              return false;
            }

            const checkedInAssets = partiallyCheckedInAssetsByBooking.get(
              linkedBooking.id
            );
            if (checkedInAssets && checkedInAssets.has(asset.id)) {
              return false;
            }

            return true;
          }
        );

        if (hasActiveBookingConflict) {
          return false;
        }

        return true;
      })
      .map((asset) => asset.id);

    const assetsToCheckinSet = new Set(assetsToCheckin);

    const kitIdsKeptOut = new Set<string>();
    for (const slice of bookingFound.bookingAssets) {
      if (
        slice.asset.type !== AssetType.INDIVIDUAL ||
        slice.asset.status !== AssetStatus.CHECKED_OUT ||
        assetsToCheckinSet.has(slice.asset.id)
      ) {
        continue;
      }
      for (const kitId of kitIdsBySliceId.get(slice.id) ?? []) {
        kitIdsKeptOut.add(kitId);
      }
    }
    const kitIdsToRelease = kitIds.filter((kitId) => !kitIdsKeptOut.has(kitId));

    const explicitByBookingAssetId = new Map<string, CheckinDispositionInput>(
      checkins
        ?.filter((d) => d.bookingAssetId)
        .map((d) => [d.bookingAssetId!, d]) ?? []
    );
    const explicitByAssetId = new Map<string, CheckinDispositionInput>(
      checkins?.filter((d) => !d.bookingAssetId).map((d) => [d.assetId, d]) ??
        []
    );

    const qtyTrackedSlices = bookingFound.bookingAssets
      .filter((ba) => ba.asset.type === AssetType.QUANTITY_TRACKED)
      .map((ba) => ({
        id: ba.id,
        assetId: ba.assetId,
        assetKitId: ba.assetKitId,
        sourceKitId: ba.sourceKitId,
        sourceLocationId: ba.sourceLocationId,
        consumptionType: ba.asset.consumptionType,
        title: ba.asset.title,
        quantity: ba.quantity,
        checkedOutAt: ba.checkedOutAt ?? null,
        checkedOutQuantity: ba.checkedOutQuantity ?? 0,
      }))
      .sort((a, b) =>
        a.assetId !== b.assetId
          ? a.assetId < b.assetId
            ? -1
            : 1
          : compareSlicesForGreedyFill(a, b)
      );

    const qtyTrackedAssetIds = [
      ...new Set(qtyTrackedSlices.map((s) => s.assetId)),
    ];

    type CheckinQtySummary = {
      assetId: string;
      title: string;
      type: AssetType;
      unitOfMeasure: string | null;
      returned: number;
      consumed: number;
      lost: number;
      damaged: number;
    };

    const qtySummariesRef: { value: CheckinQtySummary[] } = { value: [] };

    const checkedInBookingAssets = bookingFound.bookingAssets.filter(
      (ba) =>
        (ba.asset.type === AssetType.QUANTITY_TRACKED ||
          assetsToCheckinSet.has(ba.asset.id)) &&
        Boolean(ba.checkedOutAt) &&
        !ba.checkedInAt
    );

    const destroyedKitUnitsRef: { value: DestroyedKitUnitsResult | null } = {
      value: null,
    };

    const updatedBooking = await db.$transaction(
      async (tx) => {
        assertBookingIsCheckinable({
          status: await lockBookingForStatusCheck(tx, id, organizationId),
          bookingId: id,
        });

        const checkinRemaining = await computeBookingCheckinRemaining(tx, id, [
          ...qtyTrackedAssetIds,
        ]);
        const assetRemainingSoFar = checkinRemaining.byAsset;

        const consumedAssetLevelExplicit = new Set<string>();

        const summaryByAssetId = new Map<string, CheckinQtySummary>();

        const quantityChangeEvents: Parameters<typeof recordEvents>[0] = [];

        const destroyedUnitsByAssetKitId = new Map<string, number>();

        const stockChangesByAssetId = new Map<string, StockChangeInput>();

        const accountedBySliceId = new Map<string, number>();
        if (qtyTrackedAssetIds.length > 0) {
          const loggedRows = await tx.consumptionLog.findMany({
            where: {
              bookingId: id,
              assetId: { in: qtyTrackedAssetIds },
              category: { in: [...CHECKIN_DISPOSITION_CATEGORIES] },
            },
            select: {
              assetId: true,
              bookingAssetId: true,
              category: true,
              quantity: true,
            },
          });
          const loggedDispositions = loggedRows.flatMap((row) =>
            isCheckinDispositionCategory(row.category)
              ? [{ ...row, category: row.category }]
              : []
          );
          for (const assetId of qtyTrackedAssetIds) {
            const spread = spreadSessionDispositionsOverSlices({
              slices: qtyTrackedSlices
                .filter((slice) => slice.assetId === assetId)
                .map((slice) => ({
                  id: slice.id,
                  assetKitId: slice.assetKitId,
                  booked: slice.quantity,
                  owed: resolveSentUnits(slice),
                })),
              priorLogs: [],
              sessionLogs: loggedDispositions.filter(
                (log) => log.assetId === assetId
              ),
            });
            for (const [sliceId, onSlice] of spread) {
              accountedBySliceId.set(
                sliceId,
                onSlice.returned +
                  onSlice.consumed +
                  onSlice.lost +
                  onSlice.damaged
              );
            }
          }
        }

        const unitsStillOutOn = (slice: (typeof qtyTrackedSlices)[number]) =>
          Math.max(
            0,
            resolveSentUnits(slice) - (accountedBySliceId.get(slice.id) ?? 0)
          );

        const assetIdsWithUnitsStillOut = new Set(
          qtyTrackedSlices
            .filter((slice) => unitsStillOutOn(slice) > 0)
            .map((slice) => slice.assetId)
        );

        for (const slice of qtyTrackedSlices) {
          const sliceRemaining = checkinRemaining.bySlice.get(slice.id) ?? 0;
          if (sliceRemaining <= 0) continue;
          const assetCap = assetRemainingSoFar.get(slice.assetId) ?? 0;
          const cap = Math.min(sliceRemaining, assetCap);
          if (cap <= 0) continue;

          const unitsStillOut = unitsStillOutOn(slice);
          const claimable = Math.min(cap, unitsStillOut);

          let explicit = explicitByBookingAssetId.get(slice.id);
          if (!explicit) {
            const assetExplicit = explicitByAssetId.get(slice.assetId);
            if (
              assetExplicit &&
              !consumedAssetLevelExplicit.has(slice.assetId) &&
              (unitsStillOut > 0 ||
                !assetIdsWithUnitsStillOut.has(slice.assetId))
            ) {
              explicit = assetExplicit;
              consumedAssetLevelExplicit.add(slice.assetId);
            }
          }

          const disposition: CheckinDispositionInput = explicit ?? {
            assetId: slice.assetId,
            ...(slice.consumptionType === "ONE_WAY"
              ? { consumed: claimable }
              : { returned: claimable }),
          };

          const claimed = sumDisposition(disposition);
          if (claimed === 0) {
            continue;
          }

          if (claimed > claimable) {
            throw new ShelfError({
              cause: null,
              status: 400,
              label,
              message:
                unitsStillOut === 0
                  ? `Cannot check in "${slice.title}": none of its units are out on this booking.`
                  : `Cannot check in ${claimed} units for "${slice.title}". Only ${claimable} are out on this booking.`,
              shouldBeCaptured: false,
            });
          }

          if (!userId) {
            throw new ShelfError({
              cause: null,
              status: 400,
              label,
              message:
                "Internal error: userId is required to check in a booking with quantity-tracked assets.",
            });
          }

          const locked = await lockAssetForQuantityUpdate(
            tx,
            slice.assetId,
            organizationId
          );

          const poolDecrement =
            (disposition.consumed ?? 0) +
            (disposition.lost ?? 0) +
            (disposition.damaged ?? 0);

          if (poolDecrement > 0 && !stockChangesByAssetId.has(slice.assetId)) {
            stockChangesByAssetId.set(slice.assetId, {
              assetId: slice.assetId,
              before: await readStockState(tx, {
                assetId: slice.assetId,
                organizationId,
              }),
              events: [],
            });
          }

          if (poolDecrement > 0) {
            const custodyAgg = await tx.custody.aggregate({
              where: { assetId: slice.assetId },
              _sum: { quantity: true },
            });
            const inCustody = custodyAgg._sum?.quantity ?? 0;
            const projected = (locked.quantity ?? 0) - poolDecrement;
            if (projected < inCustody) {
              throw new ShelfError({
                cause: null,
                status: 400,
                label,
                message: `Cannot remove ${poolDecrement} units from "${locked.title}" — ${inCustody} are currently in custody and would be left uncovered.`,
                shouldBeCaptured: false,
              });
            }
          }

          const dispBookingAssetId = disposition.bookingAssetId ?? slice.id;
          if ((disposition.returned ?? 0) > 0) {
            await createConsumptionLog({
              assetId: slice.assetId,
              category: "RETURN",
              quantity: disposition.returned!,
              userId: userId!,
              bookingId: id,
              bookingAssetId: dispBookingAssetId,
              locationId: slice.sourceLocationId,
              tx,
            });
          }

          if (poolDecrement > 0) {
            const beforeQuantity = locked.quantity ?? 0;
            await tx.asset.update({
              where: { id: slice.assetId },
              data: { quantity: { decrement: poolDecrement } },
            });
            quantityChangeEvents.push({
              organizationId,
              actorUserId: userId ?? null,
              action: "ASSET_QUANTITY_CHANGED",
              entityType: "ASSET",
              entityId: slice.assetId,
              assetId: slice.assetId,
              field: "quantity",
              fromValue: beforeQuantity,
              toValue: beforeQuantity - poolDecrement,
            });

            const reconcile = await reconcileManualPlacementsForStockDecrease({
              assetId: slice.assetId,
              newTotal: beforeQuantity - poolDecrement,
              tx,
              sources: checkinPlacementSources({
                slice,
                consumed: disposition.consumed,
                lost: disposition.lost,
                damaged: disposition.damaged,
              }),
            });

            reportAmbiguousPlacementReconcile({
              result: reconcile,
              context: "Check-in",
              additionalData: { assetId: slice.assetId, bookingId: id },
            });

            stockChangesByAssetId.get(slice.assetId)?.events?.push(
              ...checkinStockEvents({
                slice,
                disposition,
                bookingId: id,
                bookingAssetId: dispBookingAssetId,
              })
            );
            if (slice.assetKitId) {
              destroyedUnitsByAssetKitId.set(
                slice.assetKitId,
                (destroyedUnitsByAssetKitId.get(slice.assetKitId) ?? 0) +
                  poolDecrement
              );
            }
          }

          assetRemainingSoFar.set(slice.assetId, assetCap - claimed);

          const existing = summaryByAssetId.get(slice.assetId) ?? {
            assetId: slice.assetId,
            title: locked.title,
            type: locked.type,
            unitOfMeasure: locked.unitOfMeasure,
            returned: 0,
            consumed: 0,
            lost: 0,
            damaged: 0,
          };
          existing.returned += disposition.returned ?? 0;
          existing.consumed += disposition.consumed ?? 0;
          existing.lost += disposition.lost ?? 0;
          existing.damaged += disposition.damaged ?? 0;
          summaryByAssetId.set(slice.assetId, existing);
        }

        if (stockChangesByAssetId.size > 0) {
          await recordStockChanges(tx, {
            organizationId,
            userId: userId!,
            changes: [...stockChangesByAssetId.values()],
          });
        }

        if (quantityChangeEvents.length > 0) {
          await recordEvents(quantityChangeEvents, tx);
        }

        qtySummariesRef.value.push(...summaryByAssetId.values());

        if (assetsToCheckin.length > 0) {
          await tx.asset.updateMany({
            where: {
              id: { in: assetsToCheckin },
              type: AssetType.INDIVIDUAL,
              organizationId,
            },
            data: { status: AssetStatus.AVAILABLE },
          });

          const qtyAssetIds = bookingFoundAssets
            .filter(
              (a) =>
                a.type === "QUANTITY_TRACKED" && assetsToCheckin.includes(a.id)
            )
            .map((a) => a.id);

          if (qtyAssetIds.length > 0) {
            await reconcileAssetStatusForBookingExit({
              tx,
              assetIds: qtyAssetIds,
              excludeBookingIds: [id],
              organizationId,
            });
          }
        }
        if (kitIdsToRelease.length > 0) {
          await releaseCheckedOutKits(tx, {
            kitIds: kitIdsToRelease,
            organizationId,
            excludeBookingIds: [id],
          });
        }

        if (checkedInBookingAssets.length > 0) {
          await recordEvents(
            checkedInBookingAssets.map((ba) => ({
              organizationId,
              actorUserId: userId ?? null,
              action: "BOOKING_CHECKED_IN" as const,
              entityType: "BOOKING" as const,
              entityId: bookingFound.id,
              bookingId: bookingFound.id,
              assetId: ba.asset.id,
              meta: {
                ...assetQtyMeta(ba.asset, ba.quantity),
                ...bookingMethodMeta(provenance, [ba.id]),
              },
            })),
            tx
          );
        }

        await tx.bookingAsset.updateMany({
          where: {
            bookingId: bookingFound.id,
            checkedOutAt: { not: null },
            checkedInAt: null,
          },
          data: { checkedInAt: new Date(), checkedInById: userId },
        });

        if (userId && destroyedUnitsByAssetKitId.size > 0) {
          destroyedKitUnitsRef.value = await removeDestroyedUnitsFromKits(tx, {
            destroyedUnitsByAssetKitId,
            organizationId,
            actorUserId: userId,
            bookingId: bookingFound.id,
          });
        }

        return tx.booking.update({
          where: { id: bookingFound.id },
          data: dataToUpdate,
          include: {
            ...BOOKING_INCLUDE_FOR_EMAIL,
            bookingAssets: {
              include: {
                asset: {
                  select: {
                    id: true,
                    assetKits: { select: { kitId: true } },
                  },
                },
              },
            },
          },
        });
      },
      { timeout: 15000 }
    );

    let actor: string | undefined;

    if (userId) {
      const actingUser = await getUserByID(userId, {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          displayName: true,
        } satisfies Prisma.UserSelect,
      });
      actor = wrapUserLinkForNote({ ...actingUser, id: userId });

      if (specificAssetIds && specificAssetIds.length > 0) {
        const assetsWithKitInfo = await assetDb.findMany({
          where: { id: { in: specificAssetIds }, organizationId },
          select: {
            id: true,
            title: true,
            assetKits: {
              select: { kit: { select: { id: true, name: true } } },
            },
          },
        });

        const kitIds = getKitIdsByAssets(
          (updatedBooking.bookingAssets || [])
            .map((ba) => ba.asset)
            .filter((a) => specificAssetIds?.includes(a.id))
        );
        const completeKits: Array<{ id: string; name: string }> = [];
        const standaloneAssets: Array<{ id: string; title: string }> = [];
        const processedKitIds = new Set<string>();

        for (const asset of assetsWithKitInfo) {
          const assetKit = asset.assetKits?.[0]?.kit;
          if (
            assetKit &&
            kitIds.includes(assetKit.id) &&
            !processedKitIds.has(assetKit.id)
          ) {
            completeKits.push({ id: assetKit.id, name: assetKit.name });
            processedKitIds.add(assetKit.id);
          } else if (!assetKit) {
            standaloneAssets.push({ id: asset.id, title: asset.title });
          }
        }

        const hasKits = completeKits.length > 0;
        const hasAssets = standaloneAssets.length > 0;
        let itemsDescription = "";

        if (hasKits && hasAssets) {
          const kitContent = wrapKitsWithDataForNote(
            completeKits,
            "checked in"
          );
          const assetContent = wrapAssetsWithDataForNote(
            standaloneAssets,
            "checked in"
          );
          itemsDescription = `${assetContent} and ${kitContent}`;
        } else if (hasKits) {
          itemsDescription = wrapKitsWithDataForNote(
            completeKits,
            "checked in"
          );
        } else if (hasAssets) {
          itemsDescription = wrapAssetsWithDataForNote(
            standaloneAssets,
            "checked in"
          );
        }

        const fromStatusBadge = wrapBookingStatusForNote(
          bookingFound.status,
          updatedBooking.custodianUserId || undefined
        );
        const toStatusBadge = wrapBookingStatusForNote(
          BookingStatus.COMPLETE,
          updatedBooking.custodianUserId || undefined
        );

        await createSystemBookingNote({
          bookingId: updatedBooking.id,
          organizationId,
          content: `${actor} performed a partial check-in: ${itemsDescription}${bookingMethodClause(
            provenance,
            outstandingSliceIds(
              bookingFound.bookingAssets.filter((ba) =>
                specificAssetIds.includes(ba.asset.id)
              )
            )
          )} and completed the booking. Status changed from ${fromStatusBadge} to ${toStatusBadge}`,
        });

        await recordBookingStatusChangedEvent({
          organizationId,
          bookingId: updatedBooking.id,
          userId,
          fromStatus: bookingFound.status,
          toStatus: BookingStatus.COMPLETE,
        });
      } else {
        await createStatusTransitionNote({
          bookingId: updatedBooking.id,
          organizationId,
          fromStatus: bookingFound.status,
          toStatus: BookingStatus.COMPLETE,
          userId,
          custodianUserId: updatedBooking.custodianUserId || undefined,
          methodClause: bookingMethodClause(
            provenance,
            outstandingSliceIds(bookingFound.bookingAssets)
          ),
        });
      }

      await createWholeBookingAssetNotes({
        line: completesPartialCheckin ? "completed check-in" : "checked in",
        booking: updatedBooking,
        organizationId,
        userId,
        actor,
        provenance,
        slices: checkedInBookingAssets.map((ba) => ({
          id: ba.id,
          assetId: ba.asset.id,
        })),
      });
    }

    if (userId && actor && qtySummariesRef.value.length > 0) {
      try {
        const bookingLink = wrapLinkForNote(
          `/bookings/${updatedBooking.id}`,
          updatedBooking.name
        );

        for (const summary of qtySummariesRef.value) {
          const fmt = (qty: number) =>
            formatUnitCount(
              { type: summary.type, unitOfMeasure: summary.unitOfMeasure },
              qty
            ) ?? String(qty);

          const parts: string[] = [];
          if (summary.returned > 0)
            parts.push(`returned **${fmt(summary.returned)}**`);
          if (summary.consumed > 0)
            parts.push(`consumed **${fmt(summary.consumed)}**`);
          if (summary.lost > 0) parts.push(`**${fmt(summary.lost)}** lost`);
          if (summary.damaged > 0)
            parts.push(`**${fmt(summary.damaged)}** damaged`);

          if (parts.length > 0) {
            await createNotes({
              content: `${actor} via check-in on ${bookingLink}: ${parts.join(
                ", "
              )}.`,
              type: "UPDATE",
              userId,
              assetIds: [summary.assetId],
              organizationId,
            });
          }
        }

        const perAssetFragment = buildQtyPerAssetFragment(
          qtySummariesRef.value
        );
        if (perAssetFragment) {
          await createSystemBookingNote({
            bookingId: updatedBooking.id,
            organizationId,
            content: `${actor} dispositioned quantity-tracked assets: ${perAssetFragment}.`,
          });
        }
      } catch (noteError) {
        Logger.error(
          new ShelfError({
            cause: noteError,
            message: "Failed to write quantity check-in activity notes",
            label,
            additionalData: { userId, bookingId: id },
          })
        );
      }
    }

    if (userId && destroyedKitUnitsRef.value) {
      await noteKitUnitsDestroyedAtCheckin({
        result: destroyedKitUnitsRef.value,
        booking: { id: updatedBooking.id, name: updatedBooking.name },
        userId,
        organizationId,
      });
    }

    await cancelScheduler(updatedBooking);

    const bookingSettings = await db.bookingSettings.findUnique({
      where: { organizationId: updatedBooking.organizationId },
      select: {
        autoArchiveBookings: true,
        autoArchiveDays: true,
      },
    });

    if (bookingSettings?.autoArchiveBookings) {
      const when = new Date();
      when.setDate(when.getDate() + bookingSettings.autoArchiveDays);

      await scheduleNextBookingJob({
        data: {
          id: updatedBooking.id,
          hints,
          eventType: BOOKING_SCHEDULER_EVENTS_ENUM.autoArchiveHandler,
        },
        when,
      });
    }

    const recipients = await getBookingNotificationRecipients({
      booking: updatedBooking,
      eventType: "CHECKIN",
      organizationId: updatedBooking.organizationId,
      editorUserId: userId,
    });

    if (recipients.length > 0) {
      const custodian =
        resolveUserDisplayName(updatedBooking.custodianUser) ||
        updatedBooking.custodianTeamMember?.name ||
        "";

      const actor = await resolveBookingEmailActor({
        userId,
        label: "Completed by",
      });

      await sendBookingEmailToAllRecipients({
        eventType: "CHECKIN",
        recipients,
        booking: updatedBooking,
        buildText: (textArgs) =>
          completedBookingEmailContent({
            ...textArgs,
            bookingName: updatedBooking.name,
            assetsCount: updatedBooking._count.bookingAssets,
            custodian,
            from: updatedBooking.from!,
            to: updatedBooking.to!,
            bookingId: updatedBooking.id,
            customEmailFooter: updatedBooking.organization.customEmailFooter,
          }),
        buildHeading: () =>
          `Your booking has been completed: "${updatedBooking.name}"`,
        hints,
        actor,
        actorUserId: userId,
      });
    }

    await notifyLowStockForDecrementedAssets({
      summaries: qtySummariesRef.value,
      organizationId,
      bookingId: id,
      userId,
      context: "booking check-in",
    });

    return updatedBooking;
  } catch (cause) {
    throw new ShelfError({
      cause,
      label,
      message: isLikeShelfError(cause)
        ? cause.message
        : "Something went wrong while checking in booking.",
    });
  }
}

export type CheckinDispositionInput = {
  assetId: string;
  bookingAssetId?: string | null;
  returned?: number;
  consumed?: number;
  lost?: number;
  damaged?: number;
};

function sumDisposition(d: CheckinDispositionInput): number {
  return (
    (d.returned ?? 0) + (d.consumed ?? 0) + (d.lost ?? 0) + (d.damaged ?? 0)
  );
}

export type CheckoutDispositionInput = {
  assetId: string;
  bookingAssetId?: string | null;
  quantity: number;
  defaultAllRemaining?: boolean;
};

export type CheckoutQtyDispositionSummary = {
  assetId: string;
  title: string;
  type: AssetType;
  unitOfMeasure: string | null;
  quantity: number;
};

function buildQtyPerAssetFragment(
  summaries: Array<{
    assetId: string;
    title: string;
    type: AssetType;
    unitOfMeasure: string | null;
    returned: number;
    consumed: number;
    lost: number;
    damaged: number;
    pendingAfter?: number;
  }>
): string {
  const fragments: string[] = [];
  for (const s of summaries) {
    const fmt = (qty: number) =>
      formatUnitCount({ type: s.type, unitOfMeasure: s.unitOfMeasure }, qty) ??
      String(qty);

    const parts: string[] = [];
    if (s.returned > 0) parts.push(`${fmt(s.returned)} returned`);
    if (s.consumed > 0) parts.push(`${fmt(s.consumed)} consumed`);
    if (s.lost > 0) parts.push(`${fmt(s.lost)} lost`);
    if (s.damaged > 0) parts.push(`${fmt(s.damaged)} damaged`);
    if (s.pendingAfter && s.pendingAfter > 0) {
      parts.push(`${fmt(s.pendingAfter)} pending`);
    }
    if (parts.length === 0) continue;
    const link = wrapLinkForNote(`/assets/${s.assetId}`, s.title);
    fragments.push(`${link} (${parts.join(", ")})`);
  }
  return fragments.join(", ");
}

export type OverriddenReservation = {
  id: string;
  name: string;
  assets: Array<{ id: string; title: string }>;
};

export function buildOverriddenReservationNotes(
  reservation: OverriddenReservation,
  current: { id: string; name: string }
): { currentBookingNote: string; reservedBookingNote: string } {
  const assetsFragment = wrapAssetsWithDataForNote(
    reservation.assets,
    "checked out"
  );
  const isPlural = reservation.assets.length > 1;
  const verb = isPlural ? "were" : "was";
  const pronoun = isPlural ? "them" : "it";

  const reservationLink = wrapLinkForNote(
    `/bookings/${reservation.id}`,
    reservation.name
  );
  const currentLink = wrapLinkForNote(`/bookings/${current.id}`, current.name);

  return {
    currentBookingNote:
      `${assetsFragment} ${verb} also reserved by ${reservationLink} for an overlapping period. ` +
      `This booking is already checked out, so it takes priority — that reservation may need ${pronoun} replaced.`,
    reservedBookingNote:
      `${assetsFragment} ${verb} checked out by ${currentLink}, which overlaps this reservation and is already in progress. ` +
      `You may need to replace ${pronoun} before this booking starts.`,
  };
}

function buildQtyPerAssetCheckoutFragment(
  summaries: Array<{
    assetId: string;
    title: string;
    type: AssetType;
    unitOfMeasure: string | null;
    checkedOut: number;
    remainingAfter: number;
    bookingAssetId: string | null;
    assetKitId: string | null;
    kitName: string | null;
    sliceBooked: number;
  }>
): string {
  const fragments: string[] = [];
  for (const s of summaries) {
    const fmt = (qty: number) =>
      formatUnitCount({ type: s.type, unitOfMeasure: s.unitOfMeasure }, qty) ??
      String(qty);
    const link = wrapLinkForNote(`/assets/${s.assetId}`, s.title);

    if (s.bookingAssetId) {
      const sliceLabel = s.assetKitId
        ?
          `in kit ${wrapNameForNote(
            stripMarkdocDelimiters(s.kitName) || "kit"
          )}`
        : "standalone";
      const sliceParts = [
        `${s.checkedOut} of ${fmt(s.sliceBooked)} checked out`,
      ];
      if (s.remainingAfter > 0) {
        sliceParts.push(`${s.remainingAfter} still booked`);
      }
      fragments.push(`${link} · ${sliceLabel} (${sliceParts.join(", ")})`);
      continue;
    }

    const parts: string[] = [];
    if (s.checkedOut > 0) parts.push(`${fmt(s.checkedOut)} checked out`);
    if (s.remainingAfter > 0) {
      parts.push(`${fmt(s.remainingAfter)} still booked`);
    }
    if (parts.length === 0) continue;
    fragments.push(`${link} (${parts.join(", ")})`);
  }
  return fragments.join(", ");
}

export async function partialCheckinBooking({
  id,
  organizationId,
  assetIds: rawAssetIds,
  checkins,
  userId,
  hints,
  intentChoice,
  provenance,
}: Pick<Booking, "id" | "organizationId"> & {
  assetIds?: Asset["id"][];
  checkins?: CheckinDispositionInput[];
  userId: User["id"];
  hints: ClientHint;
  intentChoice?: CheckinIntentEnum;
  provenance?: BookingMethodProvenance;
}) {
  try {
    const assetIds = rawAssetIds ? [...new Set(rawAssetIds)] : undefined;

    const dispositions: CheckinDispositionInput[] = [];
    const seenDispositionKeys = new Set<string>();
    const assetIdsWithDisposition = new Set<string>();
    const bareCheckinAssetIds = new Set<string>();
    for (const d of checkins ?? []) {
      const key = `${d.assetId}::${d.bookingAssetId ?? "null"}`;
      if (seenDispositionKeys.has(key)) continue;
      seenDispositionKeys.add(key);
      dispositions.push(d);
      assetIdsWithDisposition.add(d.assetId);
    }
    for (const assetId of assetIds ?? []) {
      if (!assetIdsWithDisposition.has(assetId)) {
        assetIdsWithDisposition.add(assetId);
        dispositions.push({ assetId });
        bareCheckinAssetIds.add(assetId);
      }
    }

    if (dispositions.length === 0) {
      throw new ShelfError({
        cause: null,
        status: 400,
        label,
        message: "No assets provided for check-in.",
        shouldBeCaptured: false,
      });
    }

    const effectiveAssetIds = dispositions.map((d) => d.assetId);

    const hasQuantityDispositions = dispositions.some(
      (d) => sumDisposition(d) > 0
    );

    const user = await getUserByID(userId, {
      select: {
        id: true,
        firstName: true,
        lastName: true,
        displayName: true,
      } satisfies Prisma.UserSelect,
    });
    const bookingFound = await bookingDb
      .findUniqueOrThrow({
        where: { id, organizationId },
        include: {
          bookingAssets: {
            include: {
              asset: {
                select: {
                  id: true,
                  type: true,
                  assetKits: { select: { kitId: true } },
                },
              },
            },
          },
        },
      })
      .catch((cause) => {
        throw new ShelfError({
          cause,
          status: 404,
          label,
          message:
            "Booking not found, are you sure it exists in current workspace?",
          shouldBeCaptured: !isNotFoundError(cause),
        });
      });

    const bookingFoundAssets = bookingFound.bookingAssets.map((ba) => ba.asset);

    const assetTypeById = new Map<string, AssetType>(
      bookingFoundAssets.map((a) => [a.id, a.type])
    );

    const bookingAssetIds = new Set(bookingFoundAssets.map((a) => a.id));
    const invalidAssetIds = effectiveAssetIds.filter(
      (id_) => !bookingAssetIds.has(id_)
    );
    if (invalidAssetIds.length > 0) {
      throw new ShelfError({
        cause: null,
        status: 400,
        label,
        message: `Some assets are not part of this booking: ${invalidAssetIds.join(
          ", "
        )}`,
        shouldBeCaptured: false,
      });
    }

    for (const d of dispositions) {
      const isQty = assetTypeById.get(d.assetId) === AssetType.QUANTITY_TRACKED;
      if (
        isQty &&
        sumDisposition(d) === 0 &&
        !bareCheckinAssetIds.has(d.assetId)
      ) {
        throw new ShelfError({
          cause: null,
          status: 400,
          label,
          message:
            "Quantity-tracked assets must include at least one non-zero disposition (returned, consumed, lost, or damaged).",
          shouldBeCaptured: false,
        });
      }
    }

    const sliceById = new Map(
      bookingFound.bookingAssets.map((ba) => [ba.id, ba])
    );

    const assetIdsWithACheckedOutSlice = new Set(
      bookingFound.bookingAssets
        .filter((ba) => Boolean(ba.checkedOutAt))
        .map((ba) => ba.assetId)
    );
    const assetIdsWithAReconciledSlice = new Set(
      bookingFound.bookingAssets
        .filter((ba) => Boolean(ba.checkedInAt))
        .map((ba) => ba.assetId)
    );
    const assetIdsWithAnOutstandingSlice = new Set(
      bookingFound.bookingAssets
        .filter((ba) => Boolean(ba.checkedOutAt) && !ba.checkedInAt)
        .map((ba) => ba.assetId)
    );

    for (const d of dispositions) {
      if (!d.bookingAssetId) continue;
      const slice = sliceById.get(d.bookingAssetId);
      if (!slice || slice.assetId !== d.assetId) {
        throw new ShelfError({
          cause: null,
          status: 400,
          label,
          message:
            "One of the submitted items does not belong to this booking.",
          shouldBeCaptured: false,
        });
      }
      if (slice.checkedInAt) {
        throw new ShelfError({
          cause: null,
          status: 400,
          label,
          message: "These assets are already checked in.",
          shouldBeCaptured: false,
        });
      }
      if (!slice.checkedOutAt) {
        throw new ShelfError({
          cause: null,
          status: 400,
          label,
          message: "Cannot check in assets that were never checked out.",
          shouldBeCaptured: false,
        });
      }
    }

    const assetIdsCoveredBySliceCheck = new Set(
      dispositions.filter((d) => d.bookingAssetId).map((d) => d.assetId)
    );

    const scannedAssets = await assetDb.findMany({
      where: { id: { in: effectiveAssetIds }, organizationId },
      select: { id: true, title: true },
    });

    const alreadyCheckedIn = scannedAssets.filter(
      (a) =>
        !assetIdsCoveredBySliceCheck.has(a.id) &&
        assetIdsWithAReconciledSlice.has(a.id) &&
        !assetIdsWithAnOutstandingSlice.has(a.id)
    );
    if (alreadyCheckedIn.length > 0) {
      throw new ShelfError({
        cause: null,
        status: 400,
        label,
        message: `These assets are already checked in: ${nameList(
          alreadyCheckedIn
        )}.`,
        shouldBeCaptured: false,
      });
    }

    const notCheckedOut = scannedAssets.filter(
      (a) =>
        !assetIdsCoveredBySliceCheck.has(a.id) &&
        !assetIdsWithACheckedOutSlice.has(a.id) &&
        !assetIdsWithAReconciledSlice.has(a.id)
    );
    if (notCheckedOut.length > 0) {
      throw new ShelfError({
        cause: null,
        status: 400,
        label,
        message: `Cannot check in assets that were never checked out: ${nameList(
          notCheckedOut
        )}.`,
        shouldBeCaptured: false,
      });
    }

    if (!hasQuantityDispositions) {
      const [checkinSessions, checkoutSessions] = await Promise.all([
        db.partialBookingCheckin.findMany({
          where: { bookingId: id, booking: { organizationId } },
          select: { assetIds: true, checkinTimestamp: true },
        }),
        db.partialBookingCheckout.findMany({
          where: { bookingId: id, booking: { organizationId } },
          select: { assetIds: true, checkoutTimestamp: true },
        }),
      ]);
      const isIndividualSliceOutstanding = makeIsIndividualSliceOutstanding({
        checkinSessions,
        checkoutSessions,
      });
      const outstandingIndividualAssetIds = new Set(
        bookingFound.bookingAssets
          .filter(
            (ba) =>
              ba.asset.type !== AssetType.QUANTITY_TRACKED &&
              isIndividualSliceOutstanding(ba)
          )
          .map((ba) => ba.assetId)
      );
      const sessionReturnedAssetIds = new Set(
        checkinSessions.flatMap((session) => session.assetIds)
      );
      const qtyAssetIdsOutByMarker = new Set(
        bookingFound.bookingAssets
          .filter(
            (ba) =>
              ba.asset.type === AssetType.QUANTITY_TRACKED &&
              isSliceOutByMarker(ba)
          )
          .map((ba) => ba.assetId)
      );
      const providedAssetIds = new Set(effectiveAssetIds);

      const outstandingAssetIds = [...assetIdsWithACheckedOutSlice].filter(
        (assetId) =>
          assetTypeById.get(assetId) === AssetType.QUANTITY_TRACKED
            ? !sessionReturnedAssetIds.has(assetId) ||
              qtyAssetIdsOutByMarker.has(assetId)
            : outstandingIndividualAssetIds.has(assetId)
      );

      if (
        bookingFoundAssets.length > 0 &&
        outstandingAssetIds.length > 0 &&
        outstandingAssetIds.every((assetId) => providedAssetIds.has(assetId))
      ) {
        const completedBooking = await checkinBooking({
          id,
          organizationId,
          hints,
          intentChoice,
          userId,
          specificAssetIds: effectiveAssetIds,
          provenance,
          completesPartialCheckin: true,
        });

        return {
          booking: completedBooking,
          checkedInAssetCount: effectiveAssetIds.length,
          remainingAssetCount: 0,
          isComplete: true,
        };
      }
    }

    const kitIdsBySliceId = await getKitIdsBySlice({
      slices: bookingFound.bookingAssets.map((ba) => ({
        id: ba.id,
        assetKitId: ba.assetKitId ?? null,
        sourceKitId: ba.sourceKitId ?? null,
        assetKits: ba.asset?.assetKits ?? [],
        assetType: ba.asset.type,
      })),
      organizationId,
    });

    type QtyDispositionSummary = {
      assetId: string;
      title: string;
      type: AssetType;
      unitOfMeasure: string | null;
      returned: number;
      consumed: number;
      lost: number;
      damaged: number;
      pendingAfter: number;
    };

    const txResult = await db.$transaction(async (tx) => {
      const qtySummaries: QtyDispositionSummary[] = [];
      const fullyReconciledQtyAssetIds: string[] = [];

      const quantityChangeEvents: Parameters<typeof recordEvents>[0] = [];

      const qtyAssetIdsWithKitSlice = new Set(
        bookingFound.bookingAssets
          .filter(
            (ba) =>
              ba.assetKitId &&
              assetTypeById.get(ba.assetId) === AssetType.QUANTITY_TRACKED
          )
          .map((ba) => ba.assetId)
      );
      const priorLogsByAssetId = new Map<
        string,
        Array<{ bookingAssetId: string | null; quantity: number }>
      >();
      const sessionLogsByAssetId = new Map<
        string,
        Array<{
          bookingAssetId: string | null;
          category: CheckinDispositionCategory;
          quantity: number;
        }>
      >();

      const qtyAssetIdsInSession = [
        ...new Set(
          dispositions
            .filter(
              (d) => assetTypeById.get(d.assetId) === AssetType.QUANTITY_TRACKED
            )
            .map((d) => d.assetId)
        ),
      ].sort();
      const lockedAssetById = await lockAssetRowsForQuantityUpdate(
        tx,
        qtyAssetIdsInSession,
        organizationId
      );

      const checkinRemaining = await computeBookingCheckinRemaining(
        tx,
        id,
        qtyAssetIdsInSession
      );

      const custodyUnitsByAssetId = new Map<string, number>();
      if (qtyAssetIdsInSession.length > 0) {
        const custodyGroups = (await tx.custody.groupBy({
          by: ["assetId"],
          where: { assetId: { in: qtyAssetIdsInSession } },
          _sum: { quantity: true },
        })) as Array<{
          assetId: string;
          _sum: { quantity: number | null } | null;
        }>;
        for (const group of custodyGroups) {
          custodyUnitsByAssetId.set(group.assetId, group._sum?.quantity ?? 0);
        }
      }

      const kitHoldingAssetIds = qtyAssetIdsInSession.filter((assetId) =>
        qtyAssetIdsWithKitSlice.has(assetId)
      );
      if (kitHoldingAssetIds.length > 0) {
        const priorLogs = (await tx.consumptionLog.findMany({
          where: {
            bookingId: id,
            assetId: { in: kitHoldingAssetIds },
            category: { in: [...CHECKIN_DISPOSITION_CATEGORIES] },
          },
          select: { assetId: true, bookingAssetId: true, quantity: true },
        })) as Array<{
          assetId: string;
          bookingAssetId: string | null;
          quantity: number;
        }>;
        for (const assetId of kitHoldingAssetIds) {
          priorLogsByAssetId.set(
            assetId,
            priorLogs
              .filter((log) => log.assetId === assetId)
              .map(({ bookingAssetId, quantity }) => ({
                bookingAssetId,
                quantity,
              }))
          );
        }
      }

      for (const disp of dispositions) {
        if (assetTypeById.get(disp.assetId) !== AssetType.QUANTITY_TRACKED) {
          continue;
        }

        const lockedAsset = lockedAssetById.get(disp.assetId);
        if (!lockedAsset) {
          throw new ShelfError({
            cause: null,
            status: 500,
            label,
            message: "Something went wrong while checking in the booking.",
            additionalData: { assetId: disp.assetId, bookingId: id },
          });
        }

        const remaining = checkinRemaining.byAsset.get(disp.assetId) ?? 0;

        let cap = remaining;
        if (disp.bookingAssetId) {
          const sliceRemaining =
            checkinRemaining.bySlice.get(disp.bookingAssetId) ?? 0;
          cap = Math.min(cap, sliceRemaining);
        }

        if (
          bareCheckinAssetIds.has(disp.assetId) &&
          sumDisposition(disp) === 0
        ) {
          if (cap <= 0) {
            throw new ShelfError({
              cause: null,
              status: 400,
              label,
              message: `Cannot check in "${lockedAsset.title}" — no units remain to check in on this booking.`,
              shouldBeCaptured: false,
            });
          }
          const slices = bookingFound.bookingAssets.filter(
            (slice) => slice.assetId === disp.assetId
          );
          const sentOut = slices.reduce(
            (sum, slice) => sum + resolveSentUnits(slice),
            0
          );
          const logged =
            slices.reduce((sum, slice) => sum + slice.quantity, 0) - remaining;
          const unitsStillOut = Math.max(0, sentOut - logged);
          if (unitsStillOut === 0) {
            throw new ShelfError({
              cause: null,
              status: 400,
              label,
              message: `Cannot check in "${lockedAsset.title}": none of its units are out on this booking.`,
              shouldBeCaptured: false,
            });
          }
          if (lockedAsset.consumptionType === "ONE_WAY") {
            disp.consumed = Math.min(cap, unitsStillOut);
          } else {
            disp.returned = Math.min(cap, unitsStillOut);
          }
        }

        const claimed = sumDisposition(disp);

        if (claimed > cap) {
          throw new ShelfError({
            cause: null,
            status: 400,
            label,
            message: `Cannot check in ${claimed} units for "${lockedAsset.title}". Only ${cap} remaining on this booking.`,
            shouldBeCaptured: false,
          });
        }

        const poolDecrement =
          (disp.consumed ?? 0) + (disp.lost ?? 0) + (disp.damaged ?? 0);

        const stockBefore =
          poolDecrement > 0
            ? await readStockState(tx, {
                assetId: disp.assetId,
                organizationId,
              })
            : null;

        if (poolDecrement > 0) {
          const inCustody = custodyUnitsByAssetId.get(disp.assetId) ?? 0;
          const projected = (lockedAsset.quantity ?? 0) - poolDecrement;
          if (projected < inCustody) {
            throw new ShelfError({
              cause: null,
              status: 400,
              label,
              message: `Cannot remove ${poolDecrement} units from "${lockedAsset.title}" — ${inCustody} are currently in custody and would be left uncovered.`,
              shouldBeCaptured: false,
            });
          }
        }

        const dispBookingAssetId = disp.bookingAssetId ?? null;
        const sourceSlice = sliceForDisposition(bookingFound.bookingAssets, {
          assetId: disp.assetId,
          bookingAssetId: disp.bookingAssetId,
        });
        let placementSources = checkinPlacementSources({
          slice: sourceSlice,
          consumed: disp.consumed,
          lost: disp.lost,
          damaged: disp.damaged,
        });
        if (!sourceSlice && !disp.bookingAssetId && poolDecrement > 0) {
          const priorLogs = await tx.consumptionLog.findMany({
            where: {
              bookingId: id,
              assetId: disp.assetId,
              category: { in: [...CHECKIN_DISPOSITION_CATEGORIES] },
            },
            select: { bookingAssetId: true, quantity: true },
          });
          placementSources = untaggedCheckinPlacementSources({
            slices: bookingFound.bookingAssets.filter(
              (ba) => ba.assetId === disp.assetId
            ),
            priorLogs,
            returned: disp.returned,
            consumed: disp.consumed,
            lost: disp.lost,
            damaged: disp.damaged,
          });
        }
        if ((disp.returned ?? 0) > 0) {
          await createConsumptionLog({
            assetId: disp.assetId,
            category: "RETURN",
            quantity: disp.returned!,
            userId,
            bookingId: id,
            bookingAssetId: dispBookingAssetId,
            locationId: sourceSlice?.sourceLocationId ?? null,
            tx,
          });
        }

        if (qtyAssetIdsWithKitSlice.has(disp.assetId)) {
          const sessionLogs = sessionLogsByAssetId.get(disp.assetId) ?? [];
          for (const category of CHECKIN_DISPOSITION_CATEGORIES) {
            const quantity = disp[CATEGORY_FIELD[category]] ?? 0;
            if (quantity > 0) {
              sessionLogs.push({
                bookingAssetId: dispBookingAssetId,
                category,
                quantity,
              });
            }
          }
          sessionLogsByAssetId.set(disp.assetId, sessionLogs);
        }

        if (poolDecrement > 0) {
          const beforeQuantity = lockedAsset.quantity ?? 0;
          await tx.asset.update({
            where: { id: disp.assetId },
            data: { quantity: { decrement: poolDecrement } },
          });
          lockedAssetById.set(disp.assetId, {
            ...lockedAsset,
            quantity: beforeQuantity - poolDecrement,
          });
          quantityChangeEvents.push({
            organizationId,
            actorUserId: userId,
            action: "ASSET_QUANTITY_CHANGED",
            entityType: "ASSET",
            entityId: disp.assetId,
            assetId: disp.assetId,
            field: "quantity",
            fromValue: beforeQuantity,
            toValue: beforeQuantity - poolDecrement,
          });

          const reconcile = await reconcileManualPlacementsForStockDecrease({
            assetId: disp.assetId,
            newTotal: beforeQuantity - poolDecrement,
            tx,
            sources: placementSources,
          });

          reportAmbiguousPlacementReconcile({
            result: reconcile,
            context: "Partial check-in",
            additionalData: { assetId: disp.assetId, bookingId: id },
          });

          await recordStockChanges(tx, {
            organizationId,
            userId,
            changes: [
              {
                assetId: disp.assetId,
                before: stockBefore,
                events: checkinStockEvents({
                  slice: sourceSlice,
                  disposition: disp,
                  bookingId: id,
                  bookingAssetId: dispBookingAssetId,
                }),
              },
            ],
          });
        }

        const pendingAfter = remaining - claimed;
        checkinRemaining.byAsset.set(disp.assetId, pendingAfter);
        if (pendingAfter === 0) {
          fullyReconciledQtyAssetIds.push(disp.assetId);
        }

        qtySummaries.push({
          assetId: disp.assetId,
          title: lockedAsset.title,
          type: lockedAsset.type,
          unitOfMeasure: lockedAsset.unitOfMeasure,
          returned: disp.returned ?? 0,
          consumed: disp.consumed ?? 0,
          lost: disp.lost ?? 0,
          damaged: disp.damaged ?? 0,
          pendingAfter,
        });
      }

      if (quantityChangeEvents.length > 0) {
        await recordEvents(quantityChangeEvents, tx);
      }

      const individualAssetIds = effectiveAssetIds.filter(
        (id_) => assetTypeById.get(id_) === AssetType.INDIVIDUAL
      );
      if (individualAssetIds.length > 0) {
        await tx.asset.updateMany({
          where: { id: { in: individualAssetIds }, organizationId },
          data: { status: AssetStatus.AVAILABLE },
        });
      }

      const qtyCheckinIds = [
        ...new Set(
          effectiveAssetIds.filter(
            (id_) => assetTypeById.get(id_) === AssetType.QUANTITY_TRACKED
          )
        ),
      ];
      if (qtyCheckinIds.length > 0) {
        const [heldByOtherBookings, heldInCustody] = (await Promise.all([
          tx.bookingAsset.groupBy({
            by: ["assetId"],
            where: {
              assetId: { in: qtyCheckinIds },
              bookingId: { not: id },
              booking: {
                status: {
                  in: [BookingStatus.ONGOING, BookingStatus.OVERDUE],
                },
              },
            },
          }),
          tx.custody.groupBy({
            by: ["assetId"],
            where: { assetId: { in: qtyCheckinIds } },
          }),
        ])) as [Array<{ assetId: string }>, Array<{ assetId: string }>];
        const stillHeld = new Set([
          ...heldByOtherBookings.map((row) => row.assetId),
          ...heldInCustody.map((row) => row.assetId),
        ]);
        const freedAssetIds = qtyCheckinIds.filter(
          (assetId) => !stillHeld.has(assetId)
        );
        if (freedAssetIds.length > 0) {
          await tx.asset.updateMany({
            where: { id: { in: freedAssetIds }, organizationId },
            data: { status: AssetStatus.AVAILABLE },
          });
        }
      }

      const sessionReconciledAssetIds = [
        ...individualAssetIds,
        ...fullyReconciledQtyAssetIds,
      ];
      await tx.partialBookingCheckin.create({
        data: {
          bookingId: id,
          checkedInById: userId,
          assetIds: sessionReconciledAssetIds,
          checkinCount: sessionReconciledAssetIds.length,
        },
      });

      const settledSliceIds = new Set<string>();

      const destroyedUnitsByAssetKitId = new Map<string, number>();

      const isOutstandingSlice = (slice: {
        checkedOutAt: Date | null;
        checkedInAt: Date | null;
      }) => Boolean(slice.checkedOutAt) && !slice.checkedInAt;

      const bookingSlicesByAssetId = new Map<
        string,
        (typeof bookingFound.bookingAssets)[number][]
      >();
      for (const slice of bookingFound.bookingAssets) {
        const bucket = bookingSlicesByAssetId.get(slice.assetId);
        if (bucket) {
          bucket.push(slice);
        } else {
          bookingSlicesByAssetId.set(slice.assetId, [slice]);
        }
      }

      for (const assetId of individualAssetIds) {
        for (const slice of bookingSlicesByAssetId.get(assetId) ?? []) {
          if (isOutstandingSlice(slice)) {
            settledSliceIds.add(slice.id);
          }
        }
      }

      const qtyAssetIdsTouched = [
        ...new Set(qtySummaries.map((s) => s.assetId)),
      ];
      if (qtyAssetIdsTouched.length > 0) {
        const dispositionLogs = await tx.consumptionLog.findMany({
          where: {
            bookingId: id,
            assetId: { in: qtyAssetIdsTouched },
            category: { in: [...CHECKIN_DISPOSITION_CATEGORIES] },
          },
          select: { assetId: true, bookingAssetId: true, quantity: true },
        });

        const logsByAssetId = new Map<
          string,
          Array<{ bookingAssetId: string | null; quantity: number }>
        >();
        for (const log of dispositionLogs) {
          const entry = {
            bookingAssetId: log.bookingAssetId,
            quantity: log.quantity,
          };
          const bucket = logsByAssetId.get(log.assetId);
          if (bucket) {
            bucket.push(entry);
          } else {
            logsByAssetId.set(log.assetId, [entry]);
          }
        }

        for (const assetId of qtyAssetIdsTouched) {
          const slices = bookingSlicesByAssetId.get(assetId) ?? [];
          if (slices.length === 0) continue;

          const owedBySlice = new Map<string, number>();
          for (const slice of slices) {
            owedBySlice.set(slice.id, resolveSentUnits(slice));
          }

          const sessionLogs = sessionLogsByAssetId.get(assetId);
          if (sessionLogs) {
            const spread = spreadSessionDispositionsOverSlices({
              slices: slices.map((slice) => ({
                id: slice.id,
                assetKitId: slice.assetKitId,
                booked: slice.quantity,
                owed: owedBySlice.get(slice.id) ?? 0,
              })),
              priorLogs: priorLogsByAssetId.get(assetId) ?? [],
              sessionLogs,
            });
            for (const slice of slices) {
              const onSlice = spread.get(slice.id);
              const destroyed = onSlice
                ? onSlice.consumed + onSlice.lost + onSlice.damaged
                : 0;
              if (slice.assetKitId && destroyed > 0) {
                destroyedUnitsByAssetKitId.set(
                  slice.assetKitId,
                  (destroyedUnitsByAssetKitId.get(slice.assetKitId) ?? 0) +
                    destroyed
                );
              }
            }
          }

          const attributed = attributeDispositionsByBookingAsset({
            bookingAssetRows: slices.map((slice) => ({
              id: slice.id,
              quantity: owedBySlice.get(slice.id) ?? 0,
              assetKitId: slice.assetKitId,
            })),
            consumptionLogs: logsByAssetId.get(assetId) ?? [],
          });
          for (const slice of slices) {
            const owed = owedBySlice.get(slice.id) ?? 0;
            if (
              isOutstandingSlice(slice) &&
              owed > 0 &&
              (attributed.get(slice.id) ?? 0) >= owed
            ) {
              settledSliceIds.add(slice.id);
            }
          }
        }
      }

      if (settledSliceIds.size > 0) {
        await tx.bookingAsset.updateMany({
          where: {
            bookingId: id,
            id: { in: [...settledSliceIds] },
            checkedOutAt: { not: null },
            checkedInAt: null,
          },
          data: { checkedInAt: new Date(), checkedInById: userId },
        });
      }

      const kitIdsSettledHere = new Set<string>();
      const kitIdsStillOut = new Set<string>();
      for (const slice of bookingFound.bookingAssets) {
        const kitIds = kitIdsBySliceId.get(slice.id);
        if (!kitIds) continue;
        if (settledSliceIds.has(slice.id)) {
          for (const kitId of kitIds) kitIdsSettledHere.add(kitId);
        } else if (isOutstandingSlice(slice)) {
          for (const kitId of kitIds) kitIdsStillOut.add(kitId);
        }
      }

      if (kitIdsSettledHere.size > 0) {
        const stillOutNow = await tx.bookingAsset.findMany({
          where: {
            bookingId: id,
            checkedOutAt: { not: null },
            checkedInAt: null,
          },
          select: {
            id: true,
            assetKitId: true,
            sourceKitId: true,
            asset: {
              select: {
                type: true,
                assetKits: { select: { kitId: true } },
              },
            },
          },
        });
        const unseenSlices = stillOutNow.filter(
          (slice) => !sliceById.has(slice.id)
        );
        if (unseenSlices.length > 0) {
          const unseenKitIds = await getKitIdsBySlice({
            slices: unseenSlices.map((slice) => ({
              id: slice.id,
              assetKitId: slice.assetKitId,
              sourceKitId: slice.sourceKitId,
              assetKits: slice.asset?.assetKits ?? [],
              assetType: slice.asset.type,
            })),
            organizationId,
            client: tx,
          });
          for (const kitIds of unseenKitIds.values()) {
            for (const kitId of kitIds) kitIdsStillOut.add(kitId);
          }
        }
      }

      const completeKitIds = [...kitIdsSettledHere].filter(
        (kitId) => !kitIdsStillOut.has(kitId)
      );

      await releaseCheckedOutKits(tx, {
        kitIds: completeKitIds,
        organizationId,
        excludeBookingIds: [id],
      });

      const assetIdsTouchedInTx = [
        ...new Set([
          ...individualAssetIds,
          ...qtySummaries.map((s) => s.assetId),
        ]),
      ];
      const sliceIdsByAssetId = new Map<string, BatchSliceId[]>();
      for (const d of dispositions) {
        const slices = sliceIdsByAssetId.get(d.assetId) ?? [];
        slices.push(d.bookingAssetId);
        sliceIdsByAssetId.set(d.assetId, slices);
      }
      if (assetIdsTouchedInTx.length > 0) {
        await recordEvents(
          assetIdsTouchedInTx.map((assetId) => ({
            organizationId,
            actorUserId: userId,
            action: "BOOKING_PARTIAL_CHECKIN",
            entityType: "BOOKING",
            entityId: id,
            bookingId: id,
            assetId,
            meta: bookingMethodMeta(
              provenance,
              sliceIdsByAssetId.get(assetId) ?? []
            ),
          })),
          tx
        );
      }

      const bookingIsComplete = await isBookingFullyCheckedIn(tx, id);

      const destroyedKitUnits =
        destroyedUnitsByAssetKitId.size > 0
          ? await removeDestroyedUnitsFromKits(tx, {
              destroyedUnitsByAssetKitId,
              organizationId,
              actorUserId: userId,
              bookingId: id,
            })
          : null;

      const updatedBookingSnapshot = await tx.booking.findUniqueOrThrow({
        where: { id },
        include: {
          bookingAssets: true,
          custodianUser: true,
          custodianTeamMember: true,
          _count: { select: { bookingAssets: true } },
        },
      });

      if (bookingIsComplete) {
        const dataToComplete: Prisma.BookingUpdateInput = {
          status: BookingStatus.COMPLETE,
        };

        const shouldAdjustEndDate =
          updatedBookingSnapshot.status === BookingStatus.OVERDUE ||
          (!!updatedBookingSnapshot.to &&
            isBookingEarlyCheckin(updatedBookingSnapshot.to) &&
            intentChoice === CheckinIntentEnum["with-adjusted-date"]);

        if (shouldAdjustEndDate) {
          dataToComplete.originalTo = plannedEndToPreserve(
            updatedBookingSnapshot
          );

          const toDateStr = DateTime.fromJSDate(new Date(), {
            zone: hints.timeZone,
          }).toFormat(DATE_TIME_FORMAT);

          dataToComplete.to = DateTime.fromFormat(toDateStr, DATE_TIME_FORMAT, {
            zone: hints.timeZone,
          }).toJSDate();
        }

        const completedBooking = await tx.booking.update({
          where: { id },
          data: dataToComplete,
          include: {
            bookingAssets: true,
            custodianUser: true,
            custodianTeamMember: true,
            _count: { select: { bookingAssets: true } },
          },
        });

        return {
          booking: completedBooking,
          previousStatus: updatedBookingSnapshot.status,
          isComplete: true as const,
          qtySummaries,
          individualAssetIds,
          completeKitIds,
          destroyedKitUnits,
        };
      }

      return {
        booking: updatedBookingSnapshot,
        previousStatus: updatedBookingSnapshot.status,
        isComplete: false as const,
        qtySummaries,
        individualAssetIds,
        completeKitIds,
        destroyedKitUnits,
      };
    });

    if (txResult.destroyedKitUnits) {
      await noteKitUnitsDestroyedAtCheckin({
        result: txResult.destroyedKitUnits,
        booking: { id: txResult.booking.id, name: txResult.booking.name },
        userId,
        organizationId,
      });
    }

    if (txResult.isComplete) {
      await recordBookingStatusChangedEvent({
        organizationId,
        bookingId: id,
        userId,
        fromStatus: txResult.previousStatus,
        toStatus: BookingStatus.COMPLETE,
      });
    }

    try {
      const actor = wrapUserLinkForNote({ ...user, id: userId });

      const bookingLink = wrapLinkForNote(
        `/bookings/${txResult.booking.id}`,
        txResult.booking.name
      );

      const aggregatedQtySummaries: QtyDispositionSummary[] = (() => {
        const byAsset = new Map<string, QtyDispositionSummary>();
        for (const s of txResult.qtySummaries) {
          const prev = byAsset.get(s.assetId);
          if (!prev) {
            byAsset.set(s.assetId, { ...s });
          } else {
            prev.returned += s.returned;
            prev.consumed += s.consumed;
            prev.lost += s.lost;
            prev.damaged += s.damaged;
            prev.pendingAfter = s.pendingAfter;
          }
        }
        return [...byAsset.values()];
      })();

      for (const summary of aggregatedQtySummaries) {
        const fmt = (qty: number) =>
          formatUnitCount(
            { type: summary.type, unitOfMeasure: summary.unitOfMeasure },
            qty
          ) ?? String(qty);

        const parts: string[] = [];
        if (summary.returned > 0)
          parts.push(`returned **${fmt(summary.returned)}**`);
        if (summary.consumed > 0)
          parts.push(`consumed **${fmt(summary.consumed)}**`);
        if (summary.lost > 0) parts.push(`**${fmt(summary.lost)}** lost`);
        if (summary.damaged > 0)
          parts.push(`**${fmt(summary.damaged)}** damaged`);
        if (summary.pendingAfter > 0) {
          parts.push(`**${fmt(summary.pendingAfter)}** still pending`);
        }

        await createNotes({
          content: `${actor} via partial check-in on ${bookingLink}: ${parts.join(
            ", "
          )}.`,
          type: "UPDATE",
          userId,
          assetIds: [summary.assetId],
          organizationId,
        });
      }

      if (txResult.isComplete) {
        const returnedAssetIds = new Set([
          ...txResult.individualAssetIds,
          ...txResult.qtySummaries.map((s) => s.assetId),
        ]);
        await createWholeBookingAssetNotes({
          line: "completed check-in",
          booking: bookingFound,
          organizationId,
          userId,
          actor,
          provenance,
          slices: bookingFound.bookingAssets
            .filter(
              (ba) =>
                returnedAssetIds.has(ba.assetId) &&
                Boolean(ba.checkedOutAt) &&
                !ba.checkedInAt
            )
            .map((ba) => ({ id: ba.id, assetId: ba.assetId })),
        });
      } else if (txResult.individualAssetIds.length > 0) {
        await createNotes({
          content: `${actor} checked in via partial check-in on ${bookingLink}.`,
          type: "UPDATE",
          userId,
          assetIds: txResult.individualAssetIds,
          organizationId,
        });
      }

      const assetIdsTouched = [
        ...txResult.individualAssetIds,
        ...txResult.qtySummaries.map((s) => s.assetId),
      ];
      const touchedSliceIds = dispositions
        .filter((d) => assetIdsTouched.includes(d.assetId))
        .map((d) => d.bookingAssetId);
      const assetsWithKitInfo =
        assetIdsTouched.length > 0
          ? await assetDb.findMany({
              where: { id: { in: assetIdsTouched } },
              select: {
                id: true,
                title: true,
                assetKits: {
                  select: { kit: { select: { id: true, name: true } } },
                },
              },
            })
          : [];

      const completeKits: Array<{ id: string; name: string }> = [];
      const standaloneAssets: Array<{ id: string; title: string }> = [];
      const processedKitIds = new Set<string>();
      for (const asset of assetsWithKitInfo) {
        const assetKit = asset.assetKits?.[0]?.kit;
        if (
          assetKit &&
          txResult.completeKitIds.includes(assetKit.id) &&
          !processedKitIds.has(assetKit.id)
        ) {
          completeKits.push({ id: assetKit.id, name: assetKit.name });
          processedKitIds.add(assetKit.id);
        } else if (
          !assetKit ||
          !txResult.completeKitIds.includes(assetKit.id)
        ) {
          standaloneAssets.push({ id: asset.id, title: asset.title });
        }
      }

      const hasKits = completeKits.length > 0;
      const hasAssets = standaloneAssets.length > 0;
      let itemsDescription = "";
      if (hasKits && hasAssets) {
        itemsDescription = `${wrapAssetsWithDataForNote(
          standaloneAssets,
          "checked in"
        )} and ${wrapKitsWithDataForNote(completeKits, "checked in")}`;
      } else if (hasKits) {
        itemsDescription = wrapKitsWithDataForNote(completeKits, "checked in");
      } else if (hasAssets) {
        itemsDescription = wrapAssetsWithDataForNote(
          standaloneAssets,
          "checked in"
        );
      }

      const qtyPerAsset = buildQtyPerAssetFragment(aggregatedQtySummaries);
      const qtyTail = qtyPerAsset ? ` — qty: ${qtyPerAsset}` : "";

      if (txResult.isComplete) {
        const fromStatusBadge = wrapBookingStatusForNote(
          txResult.previousStatus,
          txResult.booking.custodianUserId || undefined
        );
        const toStatusBadge = wrapBookingStatusForNote(
          BookingStatus.COMPLETE,
          txResult.booking.custodianUserId || undefined
        );
        await createSystemBookingNote({
          bookingId: id,
          organizationId,
          content: `${actor} performed a partial check-in: ${itemsDescription}${qtyTail}${bookingMethodClause(
            provenance,
            touchedSliceIds
          )} and completed the booking. Status changed from ${fromStatusBadge} to ${toStatusBadge}`,
        });
      } else {
        await createSystemBookingNote({
          bookingId: id,
          organizationId,
          content: `${actor} performed a partial check-in: ${itemsDescription}${qtyTail}${bookingMethodClause(
            provenance,
            touchedSliceIds
          )}.`,
        });
      }
    } catch (noteError) {
      Logger.error(
        new ShelfError({
          cause: noteError,
          message: "Failed to write check-in activity notes",
          label,
          additionalData: { userId, bookingId: id },
        })
      );
    }

    const outstandingBookingAssets = await db.bookingAsset.findMany({
      where: { bookingId: id },
      select: {
        assetId: true,
        checkedOutAt: true,
        checkedInAt: true,
        asset: { select: { type: true } },
      },
    });
    const [allSessions, allCheckoutSessions] = await Promise.all([
      db.partialBookingCheckin.findMany({
        where: { bookingId: id },
        select: { assetIds: true, checkinTimestamp: true },
      }),
      db.partialBookingCheckout.findMany({
        where: { bookingId: id },
        select: { assetIds: true, checkoutTimestamp: true },
      }),
    ]);
    const isIndividualSliceStillOut = makeIsIndividualSliceOutstanding({
      checkinSessions: allSessions,
      checkoutSessions: allCheckoutSessions,
    });
    const slicesByAssetId = new Map<string, typeof outstandingBookingAssets>();
    for (const ba of outstandingBookingAssets) {
      const slices = slicesByAssetId.get(ba.assetId);
      if (slices) slices.push(ba);
      else slicesByAssetId.set(ba.assetId, [ba]);
    }
    const qtyRemaining = await computeBookingCheckinRemaining(
      db,
      id,
      [...slicesByAssetId]
        .filter(
          ([, slices]) => slices[0].asset?.type === AssetType.QUANTITY_TRACKED
        )
        .map(([assetId]) => assetId)
    );
    let remainingAssetCount = 0;
    for (const [assetId, slices] of slicesByAssetId) {
      if (slices[0].asset?.type === AssetType.QUANTITY_TRACKED) {
        const rem = qtyRemaining.byAsset.get(assetId) ?? 0;
        if (rem > 0 || slices.some(isSliceOutByMarker))
          remainingAssetCount += 1;
      } else if (slices.some(isIndividualSliceStillOut)) {
        remainingAssetCount += 1;
      }
    }

    await notifyLowStockForDecrementedAssets({
      summaries: txResult.qtySummaries,
      organizationId,
      bookingId: id,
      userId,
      context: "partial booking check-in",
    });

    return {
      booking: txResult.booking,
      checkedInAssetCount: effectiveAssetIds.length,
      remainingAssetCount,
      isComplete: txResult.isComplete,
    };
  } catch (cause) {
    throw new ShelfError({
      cause,
      label,
      message: isLikeShelfError(cause)
        ? cause.message
        : "Something went wrong while partially checking in booking.",
    });
  }
}

export async function partialCheckoutBooking({
  id,
  organizationId,
  assetIds: rawAssetIds,
  checkouts,
  userId,
  hints,
  intentChoice,
  provenance,
  sourceLocations,
}: Pick<Booking, "id" | "organizationId"> & {
  assetIds?: Asset["id"][];
  checkouts?: CheckoutDispositionInput[];
  userId: User["id"];
  hints: ClientHint;
  intentChoice?: CheckoutIntentEnum;
  provenance?: BookingMethodProvenance;
  sourceLocations?: SourceLocationSubmission;
}) {
  try {
    const assetIds = rawAssetIds ? [...new Set(rawAssetIds)] : [];

    const dispositions: CheckoutDispositionInput[] = [];
    const seenDispositionKeys = new Set<string>();
    const assetIdsWithDisposition = new Set<string>();
    for (const d of checkouts ?? []) {
      const key = `${d.assetId}::${d.bookingAssetId ?? "null"}`;
      if (seenDispositionKeys.has(key)) continue;
      seenDispositionKeys.add(key);
      dispositions.push(d);
      assetIdsWithDisposition.add(d.assetId);
    }
    for (const assetId of assetIds) {
      if (!assetIdsWithDisposition.has(assetId)) {
        assetIdsWithDisposition.add(assetId);
        dispositions.push({ assetId, quantity: 1, defaultAllRemaining: true });
      }
    }

    const effectiveAssetIds = [...new Set(dispositions.map((d) => d.assetId))];

    if (dispositions.length === 0) {
      throw new ShelfError({
        cause: null,
        status: 400,
        label,
        message: "No assets provided for check-out.",
        shouldBeCaptured: false,
      });
    }

    const user = await getUserByID(userId, {
      select: {
        id: true,
        firstName: true,
        lastName: true,
        displayName: true,
      } satisfies Prisma.UserSelect,
    });
    const bookingFound = await bookingDb
      .findUniqueOrThrow({
        where: { id, organizationId },
        include: {
          bookingAssets: {
            select: {
              id: true,
              quantity: true,
              assetKitId: true,
              sourceKitId: true,
              checkedOutAt: true,
              checkedInAt: true,
              asset: {
                select: {
                  id: true,
                  status: true,
                  type: true,
                  title: true,
                  unitOfMeasure: true,
                  assetKits: {
                    select: {
                      id: true,
                      kitId: true,
                      kit: { select: { name: true } },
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
          status: 404,
          label,
          message:
            "Booking not found, are you sure it exists in current workspace?",
          shouldBeCaptured: !isNotFoundError(cause),
        });
      });

    if (
      bookingFound.status !== BookingStatus.RESERVED &&
      bookingFound.status !== BookingStatus.ONGOING &&
      bookingFound.status !== BookingStatus.OVERDUE
    ) {
      throw new ShelfError({
        cause: null,
        status: 400,
        label,
        message:
          "This booking can't be checked out in its current status. Only reserved, ongoing, or overdue bookings can have items checked out.",
        shouldBeCaptured: false,
      });
    }

    const { isExpired } = resolveExpiredCheckoutState({
      status: bookingFound.status,
      from: bookingFound.from,
      to: bookingFound.to,
      intentChoice,
      allowReschedule: false,
    });

    const bookingAssetsDeduped = (() => {
      const map = new Map<
        string,
        {
          id: string;
          status: AssetStatus;
          type: AssetType;
          title: string;
          unitOfMeasure: string | null;
          assetKits: { kitId: string }[];
        }
      >();
      for (const ba of bookingFound.bookingAssets) {
        if (!map.has(ba.asset.id)) {
          map.set(ba.asset.id, ba.asset);
        }
      }
      return [...map.values()];
    })();

    const assetTypeById = new Map<string, AssetType>(
      bookingAssetsDeduped.map((a) => [a.id, a.type])
    );

    const bookingAssetIds = new Set(bookingAssetsDeduped.map((a) => a.id));
    const invalidAssetIds = effectiveAssetIds.filter(
      (assetId) => !bookingAssetIds.has(assetId)
    );

    if (invalidAssetIds.length > 0) {
      throw new ShelfError({
        cause: null,
        status: 400,
        label,
        message: `Some assets are not part of this booking: ${invalidAssetIds.join(
          ", "
        )}`,
      });
    }

    await assertAssetsAreNotArchived({
      assetIds: effectiveAssetIds,
      organizationId,
      fix: "remove-from-booking",
      actorUserId: userId,
    });

    for (const d of dispositions) {
      const isQty = assetTypeById.get(d.assetId) === AssetType.QUANTITY_TRACKED;
      if (isQty && (!d.quantity || d.quantity <= 0)) {
        throw new ShelfError({
          cause: null,
          status: 400,
          label,
          message:
            "Quantity-tracked assets must include a positive quantity to check out.",
          shouldBeCaptured: false,
        });
      }
    }

    const assetIdBySliceId = new Map(
      bookingFound.bookingAssets.map((ba) => [ba.id, ba.asset.id])
    );
    for (const d of dispositions) {
      if (
        d.bookingAssetId &&
        assetIdBySliceId.get(d.bookingAssetId) !== d.assetId
      ) {
        throw new ShelfError({
          cause: null,
          status: 400,
          label,
          message: "Invalid booking asset slice supplied for check-out.",
          shouldBeCaptured: false,
        });
      }
    }

    const returnedIndividualAssetIds = new Set(
      bookingFound.bookingAssets
        .filter(
          (ba) =>
            ba.asset.type !== AssetType.QUANTITY_TRACKED &&
            Boolean(ba.checkedInAt)
        )
        .map((ba) => ba.asset.id)
    );
    const returnedScanned = bookingAssetsDeduped.filter(
      (asset) =>
        returnedIndividualAssetIds.has(asset.id) &&
        effectiveAssetIds.includes(asset.id)
    );
    if (returnedScanned.length > 0) {
      throw new ShelfError({
        cause: null,
        status: 400,
        label,
        message: `These assets were already checked in for this booking and cannot be checked out again: ${nameList(
          returnedScanned
        )}.`,
        shouldBeCaptured: false,
      });
    }

    const alreadyCheckedOutAssetIds = await getPartiallyCheckedOutAssetIds({
      bookingId: id,
      organizationId,
    });
    const recordedAssetIdSet = new Set(alreadyCheckedOutAssetIds);
    const slicesByAssetId = new Map<
      string,
      (typeof bookingFound.bookingAssets)[number][]
    >();
    for (const ba of bookingFound.bookingAssets) {
      const list = slicesByAssetId.get(ba.asset.id) ?? [];
      list.push(ba);
      slicesByAssetId.set(ba.asset.id, list);
    }
    const alreadyCheckedOutSet = new Set([
      ...recordedAssetIdSet,
      ...[...slicesByAssetId]
        .filter(([, slices]) => slices.every(isSliceOutByMarker))
        .map(([assetId]) => assetId),
    ]);
    const providedAssetIds = new Set(effectiveAssetIds);

    const outstandingAssetIds = bookingAssetsDeduped
      .map((asset) => asset.id)
      .filter((assetId) => !alreadyCheckedOutSet.has(assetId));

    let qtyClaimsCoverFullRemaining = true;
    if (dispositions.some((d) => d.assetId)) {
      for (const d of dispositions) {
        if (assetTypeById.get(d.assetId) !== AssetType.QUANTITY_TRACKED) {
          continue;
        }
        const remainingForFull = await computeBookingAssetRemainingToCheckOut(
          db,
          id,
          d.assetId
        );
        if (d.quantity < remainingForFull) {
          qtyClaimsCoverFullRemaining = false;
          break;
        }
      }
    }

    const shouldDelegateToFullCheckout =
      bookingFound.status === BookingStatus.RESERVED &&
      recordedAssetIdSet.size === 0 &&
      bookingAssetsDeduped.length > 0 &&
      outstandingAssetIds.every((assetId) => providedAssetIds.has(assetId)) &&
      qtyClaimsCoverFullRemaining;

    if (shouldDelegateToFullCheckout) {
      const departedAt = new Date();
      const fullyCheckedOut = await checkoutBooking({
        id,
        organizationId,
        hints,
        intentChoice,
        from: bookingFound.from,
        to: bookingFound.to,
        userId,
        provenance,
        sourceLocations,
      });

      if (outstandingAssetIds.length > 0) {
        const checkoutQtyByAssetId = new Map<string, number>();
        for (const d of checkouts ?? []) {
          checkoutQtyByAssetId.set(d.assetId, d.quantity);
        }
        const outstandingQuantities = outstandingAssetIds.map(
          (assetId) => checkoutQtyByAssetId.get(assetId) ?? 1
        );
        const outstandingBookingAssetIds = outstandingAssetIds.map(() => "");
        await db.partialBookingCheckout.create({
          data: {
            bookingId: id,
            checkedOutById: userId,
            checkoutTimestamp: departedAt,
            assetIds: outstandingAssetIds,
            quantities: outstandingQuantities,
            bookingAssetIds: outstandingBookingAssetIds,
            checkoutCount: outstandingAssetIds.length,
          },
        });
      }

      return {
        booking: fullyCheckedOut,
        checkedOutAssetCount: outstandingAssetIds.length,
        remainingAssetCount: 0,
        isComplete: true,
      };
    }

    const scannedAssetsWithConflicts = await assetDb.findMany({
      where: { id: { in: assetIds }, organizationId },
      include: {
        bookingAssets: {
          ...createBookingConflictConditions({
            currentBookingId: id,
            fromDate: bookingFound.from,
            toDate: bookingFound.to,
          }),
          select: {
            booking: {
              select: { id: true, status: true, name: true },
            },
          },
        },
      },
    });

    const inCustody = scannedAssetsWithConflicts.filter(
      (a) => !isQuantityTracked(a) && a.status === AssetStatus.IN_CUSTODY
    );
    if (inCustody.length > 0) {
      const names = inCustody
        .slice(0, 3)
        .map((a) => a.title)
        .join(", ");
      const more =
        inCustody.length > 3 ? ` and ${inCustody.length - 3} more` : "";
      throw new ShelfError({
        cause: null,
        status: 400,
        label,
        title: "Assets in custody",
        message: `Cannot check out. Some assets are currently in custody: ${names}${more}. Release custody first or remove them from the booking.`,
        shouldBeCaptured: false,
      });
    }

    const inFlight = outranksReservations(bookingFound.status);

    const overriddenReservations = new Map<
      string,
      { id: string; name: string; assets: { id: string; title: string }[] }
    >();
    if (inFlight && bookingFound.from && bookingFound.to) {
      for (const asset of scannedAssetsWithConflicts) {
        if (isQuantityTracked(asset)) continue;
        for (const { booking } of asset.bookingAssets) {
          if (booking.id === id) continue;
          if (booking.status !== BookingStatus.RESERVED) continue;
          const entry = overriddenReservations.get(booking.id) ?? {
            id: booking.id,
            name: booking.name,
            assets: [],
          };
          entry.assets.push({ id: asset.id, title: asset.title });
          overriddenReservations.set(booking.id, entry);
        }
      }
    }

    if (bookingFound.from && bookingFound.to) {
      const conflicted = scannedAssetsWithConflicts.filter((a) =>
        hasAssetBookingConflicts(a, id, { ignoreReservedConflicts: inFlight })
      );
      if (conflicted.length > 0) {
        const names = conflicted
          .slice(0, 3)
          .map((a) => a.title)
          .join(", ");
        const more =
          conflicted.length > 3 ? ` and ${conflicted.length - 3} more` : "";
        throw new ShelfError({
          cause: null,
          status: 400,
          label,
          title: "Booking conflict",
          message: `Cannot check out. Some assets are already booked or checked out elsewhere: ${names}${more}. Remove the conflicted assets and try again.`,
          shouldBeCaptured: false,
        });
      }
    }

    await assertKitsNotBookedElsewhere({
      slices: bookingFound.bookingAssets
        .filter((ba) => providedAssetIds.has(ba.asset.id))
        .map((ba) => ({
          assetId: ba.asset.id,
          assetKitId: ba.assetKitId,
          sourceKitId: ba.sourceKitId,
        })),
      bookingId: id,
      from: bookingFound.from,
      to: bookingFound.to,
      organizationId,
      ignoreReservedConflicts: inFlight,
      action: "check out",
    });

    const assetIdsToCheckOut = effectiveAssetIds.filter(
      (assetId) =>
        !alreadyCheckedOutSet.has(assetId) ||
        assetTypeById.get(assetId) === AssetType.QUANTITY_TRACKED
    );
    if (assetIdsToCheckOut.length === 0) {
      throw new ShelfError({
        cause: null,
        status: 400,
        label,
        message: "All scanned assets are already checked out for this booking.",
      });
    }

    const acquireKitIdsBySliceId = await getKitIdsToAcquireBySlice({
      slices: bookingFound.bookingAssets,
      organizationId,
    });

    const sliceIdsByKitId = new Map<string, Set<string>>();
    for (const ba of bookingFound.bookingAssets) {
      for (const kitId of acquireKitIdsBySliceId.get(ba.id) ?? []) {
        const bucket = sliceIdsByKitId.get(kitId) ?? new Set<string>();
        bucket.add(ba.id);
        sliceIdsByKitId.set(kitId, bucket);
      }
    }

    type CheckoutQtySummary = {
      assetId: string;
      title: string;
      type: AssetType;
      unitOfMeasure: string | null;
      checkedOut: number;
      remainingAfter: number;
      bookingAssetId: string | null;
      assetKitId: string | null;
      kitName: string | null;
      sliceBooked: number;
    };

    const sliceInfoById = new Map<
      string,
      { sliceBooked: number; assetKitId: string | null; kitName: string | null }
    >();
    for (const ba of bookingFound.bookingAssets) {
      const assetKitId = ba.assetKitId ?? null;
      const kitName = assetKitId
        ? ba.asset.assetKits.find((ak) => ak.id === assetKitId)?.kit?.name ??
          null
        : null;
      sliceInfoById.set(ba.id, {
        sliceBooked: ba.quantity ?? 0,
        assetKitId,
        kitName,
      });
    }

    const result = await db.$transaction(
      async (tx) => {
        const lockedStatus = await lockBookingForStatusCheck(
          tx,
          id,
          organizationId
        );
        assertBookingIsOpen({
          status: lockedStatus,
          operation: "check out",
          bookingId: id,
        });
        if (lockedStatus === BookingStatus.DRAFT) {
          throw new ShelfError({
            cause: null,
            label,
            status: 400,
            shouldBeCaptured: false,
            message:
              "The booking changed while you were checking it out. Reload it and try again.",
            additionalData: { bookingId: id },
          });
        }
        if (lockedStatus === BookingStatus.RESERVED) {
          await assertRequestApprovedWithinTx(tx, {
            bookingId: id,
            organizationId,
            actorUserId: userId,
          });
        }

        const qtySummaries: CheckoutQtySummary[] = [];
        const claimedByAssetThisBatch = new Map<string, number>();
        const claimedBySliceThisBatch = new Map<string, number>();
        const titleByAssetId = new Map<string, string>();
        const qtyShapeByAssetId = new Map<
          string,
          { type: AssetType; unitOfMeasure: string | null }
        >();
        const lockedAssetById = new Map<
          string,
          Awaited<ReturnType<typeof lockAssetForQuantityUpdate>>
        >();

        const qtyDispositionAssetIds = [
          ...new Set(
            dispositions
              .filter(
                (d) =>
                  assetTypeById.get(d.assetId) === AssetType.QUANTITY_TRACKED
              )
              .map((d) => d.assetId)
          ),
        ].sort();

        for (const assetId of qtyDispositionAssetIds) {
          const lockedAsset = await lockAssetForQuantityUpdate(
            tx,
            assetId,
            organizationId
          );
          lockedAssetById.set(assetId, lockedAsset);
          titleByAssetId.set(assetId, lockedAsset.title);
          qtyShapeByAssetId.set(assetId, {
            type: lockedAsset.type,
            unitOfMeasure: lockedAsset.unitOfMeasure,
          });
        }

        const availabilityBeforeByAsset = await getAssetAvailabilityBatch(
          qtyDispositionAssetIds,
          {
            organizationId,
            window:
              bookingFound.from && bookingFound.to
                ? { from: bookingFound.from, to: bookingFound.to }
                : null,
            excludeBookingId: id,
            db: tx,
          }
        );

        const committedRemainingByAsset =
          await computeBookingAssetsRemainingToCheckOut(
            tx,
            id,
            qtyDispositionAssetIds
          );

        const sliceTaggedBookingAssetIds = [
          ...new Set(
            dispositions
              .filter(
                (d) =>
                  d.bookingAssetId &&
                  assetTypeById.get(d.assetId) === AssetType.QUANTITY_TRACKED
              )
              .map((d) => d.bookingAssetId!)
          ),
        ];
        const untaggedQtyAssetIds = new Set(
          dispositions
            .filter(
              (d) =>
                !d.bookingAssetId &&
                assetTypeById.get(d.assetId) === AssetType.QUANTITY_TRACKED
            )
            .map((d) => d.assetId)
        );
        const untaggedQtySliceIds = bookingFound.bookingAssets
          .filter((ba) => untaggedQtyAssetIds.has(ba.asset.id))
          .map((ba) => ba.id);
        const kitSliceIds = [...sliceIdsByKitId.values()].flatMap((ids) => [
          ...ids,
        ]);
        const sliceCommittedRemainingBySlice =
          await computeBookingAssetsSliceRemainingToCheckOut(tx, id, [
            ...sliceTaggedBookingAssetIds,
            ...untaggedQtySliceIds,
            ...kitSliceIds,
          ]);

        for (const disp of dispositions) {
          if (assetTypeById.get(disp.assetId) !== AssetType.QUANTITY_TRACKED) {
            continue;
          }

          const lockedAsset = lockedAssetById.get(disp.assetId)!;

          const committedRemaining =
            committedRemainingByAsset.get(disp.assetId) ?? 0;

          const claimedSoFarThisBatch =
            claimedByAssetThisBatch.get(disp.assetId) ?? 0;
          const assetCap = Math.max(
            0,
            committedRemaining - claimedSoFarThisBatch
          );

          let cap = assetCap;
          let sliceCommittedRemaining: number | null = null;
          let claimedThisSliceSoFar = 0;
          if (disp.bookingAssetId) {
            sliceCommittedRemaining =
              sliceCommittedRemainingBySlice.get(disp.bookingAssetId) ?? 0;
            claimedThisSliceSoFar =
              claimedBySliceThisBatch.get(disp.bookingAssetId) ?? 0;
            const sliceCap = Math.max(
              0,
              sliceCommittedRemaining - claimedThisSliceSoFar
            );
            cap = Math.min(cap, sliceCap);
          }

          if (disp.defaultAllRemaining && cap > 0) {
            disp.quantity = cap;
          }

          const claimed = disp.quantity;
          if (claimed > cap) {
            const capRendered =
              formatUnitCount(
                {
                  type: lockedAsset.type,
                  unitOfMeasure: lockedAsset.unitOfMeasure,
                },
                cap
              ) ?? `${cap} units`;
            throw new ShelfError({
              cause: null,
              status: 400,
              label,
              message: `Only ${capRendered} left to check out for "${lockedAsset.title}"`,
              shouldBeCaptured: false,
            });
          }

          claimedByAssetThisBatch.set(
            disp.assetId,
            claimedSoFarThisBatch + claimed
          );
          if (disp.bookingAssetId) {
            claimedBySliceThisBatch.set(
              disp.bookingAssetId,
              (claimedBySliceThisBatch.get(disp.bookingAssetId) ?? 0) + claimed
            );
          }

          const sliceInfo = disp.bookingAssetId
            ? sliceInfoById.get(disp.bookingAssetId)
            : undefined;
          const remainingAfter =
            disp.bookingAssetId && sliceCommittedRemaining !== null
              ?
                Math.max(
                  0,
                  sliceCommittedRemaining - claimedThisSliceSoFar - claimed
                )
              :
                Math.max(
                  0,
                  committedRemaining - claimedSoFarThisBatch - claimed
                );

          qtySummaries.push({
            assetId: disp.assetId,
            title: lockedAsset.title,
            type: lockedAsset.type,
            unitOfMeasure: lockedAsset.unitOfMeasure,
            checkedOut: claimed,
            bookingAssetId: disp.bookingAssetId ?? null,
            assetKitId: sliceInfo?.assetKitId ?? null,
            kitName: sliceInfo?.kitName ?? null,
            sliceBooked: sliceInfo?.sliceBooked ?? 0,
            remainingAfter,
          });
        }

        const individualToFlip = assetIdsToCheckOut.filter(
          (assetId) => assetTypeById.get(assetId) !== AssetType.QUANTITY_TRACKED
        );
        if (individualToFlip.length > 0) {
          const flipped = await tx.asset.updateMany({
            where: {
              id: { in: individualToFlip },
              organizationId,
              status: {
                notIn: [AssetStatus.CHECKED_OUT, AssetStatus.IN_CUSTODY],
              },
            },
            data: { status: AssetStatus.CHECKED_OUT },
          });

          if (flipped.count !== individualToFlip.length) {
            const taken = await tx.asset.findMany({
              where: {
                id: { in: individualToFlip },
                organizationId,
                status: {
                  in: [AssetStatus.CHECKED_OUT, AssetStatus.IN_CUSTODY],
                },
              },
              select: { title: true },
            });
            const names = taken
              .slice(0, 3)
              .map((a) => a.title)
              .join(", ");
            const more =
              taken.length > 3 ? ` and ${taken.length - 3} more` : "";
            throw new ShelfError({
              cause: null,
              status: 409,
              label,
              title: "Booking conflict",
              message: `Cannot check out. Some assets were checked out or taken into custody elsewhere while this check-out was being processed: ${names}${more}. Refresh and try again.`,
              shouldBeCaptured: false,
            });
          }
        }

        const qtyAssetsTouched = [
          ...new Set(qtySummaries.map((s) => s.assetId)),
        ];
        const bookedTotalByAsset = (() => {
          const map = new Map<string, number>();
          for (const ba of bookingFound.bookingAssets) {
            const prev = map.get(ba.asset.id) ?? 0;
            map.set(ba.asset.id, prev + (ba.quantity ?? 0));
          }
          return map;
        })();
        const qtyAssetsToFlip: string[] = [];
        for (const assetId of qtyAssetsTouched) {
          const committedRemaining =
            committedRemainingByAsset.get(assetId) ?? 0;
          const thisBatchClaim = claimedByAssetThisBatch.get(assetId) ?? 0;
          const remainingAfterAllSessions = Math.max(
            0,
            committedRemaining - thisBatchClaim
          );
          const bookedTotal = bookedTotalByAsset.get(assetId) ?? 0;
          if (bookedTotal > 0 && remainingAfterAllSessions === 0) {
            qtyAssetsToFlip.push(assetId);
          }
        }
        if (qtyAssetsToFlip.length > 0) {
          await tx.asset.updateMany({
            where: { id: { in: qtyAssetsToFlip }, organizationId },
            data: { status: AssetStatus.CHECKED_OUT },
          });
        }

        const sessionAssetIds: string[] = [];
        const sessionQuantities: number[] = [];
        const sessionBookingAssetIds: string[] = [];
        for (const disp of dispositions) {
          if (!assetIdsToCheckOut.includes(disp.assetId)) continue;
          sessionAssetIds.push(disp.assetId);
          const qty =
            assetTypeById.get(disp.assetId) === AssetType.QUANTITY_TRACKED
              ? disp.quantity
              : 1;
          sessionQuantities.push(qty);
          sessionBookingAssetIds.push(disp.bookingAssetId ?? "");
        }

        const createdSession = await tx.partialBookingCheckout.create({
          data: {
            bookingId: id,
            checkedOutById: userId,
            assetIds: sessionAssetIds,
            quantities: sessionQuantities,
            bookingAssetIds: sessionBookingAssetIds,
            checkoutCount: sessionAssetIds.length,
          },
          select: { id: true },
        });

        const taggedSliceIds = sessionBookingAssetIds.filter(Boolean);
        const untaggedAssetIds = sessionAssetIds.filter(
          (_, i) => !sessionBookingAssetIds[i]
        );

        const untaggedClaimByAsset = new Map<string, number>();
        sessionAssetIds.forEach((assetId, i) => {
          if (sessionBookingAssetIds[i]) return;
          untaggedClaimByAsset.set(
            assetId,
            (untaggedClaimByAsset.get(assetId) ?? 0) +
              (sessionQuantities[i] ?? 0)
          );
        });

        const greedySliceIds: string[] = [];
        const resolvedUntaggedAssetIds = new Set<string>();
        for (const [assetId, claimed] of untaggedClaimByAsset) {
          if (assetTypeById.get(assetId) !== AssetType.QUANTITY_TRACKED) {
            continue;
          }
          if (claimed >= (committedRemainingByAsset.get(assetId) ?? 0)) {
            continue;
          }
          let toCover = claimed;
          const picked: string[] = [];
          const slices = bookingFound.bookingAssets
            .filter((ba) => ba.asset.id === assetId)
            .sort(compareSlicesForGreedyFill);
          for (const slice of slices) {
            if (toCover <= 0) break;
            const capacity = sliceCommittedRemainingBySlice.get(slice.id) ?? 0;
            if (capacity <= 0) continue;
            picked.push(slice.id);
            toCover -= capacity;
          }
          if (toCover > 0) continue;
          greedySliceIds.push(...picked);
          resolvedUntaggedAssetIds.add(assetId);
        }

        const assetWideIds = untaggedAssetIds.filter(
          (assetId) => !resolvedUntaggedAssetIds.has(assetId)
        );
        const exactSliceIds = [...taggedSliceIds, ...greedySliceIds];
        const sliceScope = {
          bookingId: id,
          OR: [
            ...(exactSliceIds.length ? [{ id: { in: exactSliceIds } }] : []),
            ...(assetWideIds.length ? [{ assetId: { in: assetWideIds } }] : []),
          ],
        };

        if (sliceScope.OR.length > 0) {
          await tx.bookingAsset.updateMany({
            where: { ...sliceScope, checkedOutAt: null },
            data: {
              checkedOutAt: new Date(),
              checkedOutById: userId,
              checkedInAt: null,
              checkedInById: null,
            },
          });

          await tx.bookingAsset.updateMany({
            where: {
              ...sliceScope,
              checkedOutAt: { not: null },
              checkedInAt: { not: null },
            },
            data: { checkedInAt: null, checkedInById: null },
          });
        }

        const unitsBySliceId = attributeSessionCheckoutToSlices({
          sliceRows: bookingFound.bookingAssets.map((ba) => ({
            id: ba.id,
            assetId: ba.asset.id,
            quantity: ba.quantity,
            assetKitId: ba.assetKitId,
          })),
          committedRemainingBySlice: sliceCommittedRemainingBySlice,
          claims: sessionAssetIds.map((assetId, index) => ({
            assetId,
            bookingAssetId: sessionBookingAssetIds[index] || null,
            quantity: sessionQuantities[index] ?? 1,
          })),
        });

        const standaloneUnitsByAsset = new Map<string, number>();
        for (const ba of bookingFound.bookingAssets) {
          if (ba.assetKitId != null) continue;
          if (assetTypeById.get(ba.asset.id) !== AssetType.QUANTITY_TRACKED) {
            continue;
          }
          const units = unitsBySliceId.get(ba.id) ?? 0;
          if (units <= 0) continue;
          standaloneUnitsByAsset.set(
            ba.asset.id,
            (standaloneUnitsByAsset.get(ba.asset.id) ?? 0) + units
          );
        }
        const freeStockShortfalls: string[] = [];
        for (const [assetId, units] of standaloneUnitsByAsset) {
          const availability = availabilityBeforeByAsset.get(assetId);
          const physicalFree = availability?.physicalAvailable ?? 0;
          const free = inFlight
            ? physicalFree
            : Math.min(physicalFree, availability?.bookable ?? 0);
          if (units > free) {
            freeStockShortfalls.push(
              `"${
                titleByAssetId.get(assetId) ?? ""
              }": requested ${units}, only ${Math.max(0, free)} available ${
                free === physicalFree ? "right now" : "in this window"
              }`
            );
          }
        }
        if (freeStockShortfalls.length > 0) {
          throw new ShelfError({
            cause: null,
            label,
            status: 400,
            shouldBeCaptured: false,
            message: `Some quantity-tracked assets have insufficient availability:\n${freeStockShortfalls.join(
              "\n"
            )}\nThe rest are in custody, in kits, or out on or reserved for other bookings. Release custody, check units in or adjust quantities, then try again.`,
            additionalData: { bookingId: id, organizationId },
          });
        }

        await recordCheckoutSourceLocations(tx, {
          organizationId,
          sliceIds: [...unitsBySliceId]
            .filter(([, units]) => units > 0)
            .map(([sliceId]) => sliceId),
          submission: sourceLocations,
        });

        const sliceIdsByUnits = new Map<number, string[]>();
        for (const [sliceId, units] of unitsBySliceId) {
          if (units <= 0) continue;
          const ids = sliceIdsByUnits.get(units);
          if (ids) {
            ids.push(sliceId);
          } else {
            sliceIdsByUnits.set(units, [sliceId]);
          }
        }
        for (const [units, sliceIds] of sliceIdsByUnits) {
          await tx.bookingAsset.updateMany({
            where: { id: { in: sliceIds }, bookingId: id },
            data: { checkedOutQuantity: { increment: units } },
          });
        }

        const movedThisBatch = (sliceId: string) =>
          unitsBySliceId.get(sliceId) ?? 0;
        const remainingAfterBatch = (sliceId: string) =>
          (sliceCommittedRemainingBySlice.get(sliceId) ?? 0) -
          movedThisBatch(sliceId);

        const completeKitIds: string[] = [];
        const movedKitIds: string[] = [];
        for (const [kitId, sliceIds] of sliceIdsByKitId) {
          const ids = [...sliceIds];
          if (!ids.some((sliceId) => movedThisBatch(sliceId) > 0)) continue;
          movedKitIds.push(kitId);
          if (ids.every((sliceId) => remainingAfterBatch(sliceId) <= 0)) {
            completeKitIds.push(kitId);
          }
        }

        await assertKitsCheckoutable(tx, {
          kitIds: movedKitIds,
          bookingId: id,
          organizationId,
        });

        if (completeKitIds.length > 0) {
          await tx.kit.updateMany({
            where: { id: { in: completeKitIds }, organizationId },
            data: { status: KitStatus.CHECKED_OUT },
          });
        }

        const actor = wrapUserLinkForNote({ ...user, id: userId });
        if (individualToFlip.length > 0) {
          await createNotes(
            {
              content: `${actor} checked out via partial check-out.`,
              type: "UPDATE",
              userId,
              assetIds: individualToFlip,
              organizationId,
            },
            tx
          );
        }

        const eventInputs: ActivityEventInput[] = dispositions
          .filter((d) => assetIdsToCheckOut.includes(d.assetId))
          .map((d) => {
            const qtyShape =
              qtyShapeByAssetId.get(d.assetId) ??
              (() => {
                const ba = bookingAssetsDeduped.find((a) => a.id === d.assetId);
                return ba
                  ? { type: ba.type, unitOfMeasure: ba.unitOfMeasure }
                  : null;
              })();
            const qtyMeta = qtyShape ? assetQtyMeta(qtyShape, d.quantity) : {};
            return {
              organizationId,
              actorUserId: userId,
              action: "BOOKING_PARTIAL_CHECKOUT",
              entityType: "BOOKING",
              entityId: id,
              bookingId: id,
              assetId: d.assetId,
              meta: {
                ...qtyMeta,
                partialCheckoutSessionId: createdSession.id,
                ...bookingMethodMeta(provenance, [d.bookingAssetId]),
              },
            };
          });
        if (eventInputs.length > 0) {
          await recordEvents(eventInputs, tx);
        }

        let bookingStatusChanged = false;
        if (lockedStatus === BookingStatus.RESERVED) {
          const transitionData: Prisma.BookingUpdateInput = {
            status: isExpired ? BookingStatus.OVERDUE : BookingStatus.ONGOING,
          };

          if (
            bookingFound.from &&
            isBookingEarlyCheckout(bookingFound.from) &&
            intentChoice === CheckoutIntentEnum["with-adjusted-date"]
          ) {
            transitionData.originalFrom = plannedStartToPreserve(bookingFound);
            const fromDateStr = DateTime.fromJSDate(new Date(), {
              zone: hints.timeZone,
            }).toFormat(DATE_TIME_FORMAT);
            transitionData.from = DateTime.fromFormat(
              fromDateStr,
              DATE_TIME_FORMAT,
              { zone: hints.timeZone }
            ).toJSDate();
          }

          await tx.booking.update({
            where: { id },
            data: transitionData,
            select: { id: true },
          });
          bookingStatusChanged = true;
        }

        const assetsWithKitInfo = await tx.asset.findMany({
          where: { id: { in: assetIdsToCheckOut }, organizationId },
          select: {
            id: true,
            title: true,
            assetKits: {
              select: {
                kit: { select: { id: true, name: true } },
              },
              take: 1,
            },
          },
        });

        const completeKits: Array<{ id: string; name: string }> = [];
        const standaloneAssets: Array<{ id: string; title: string }> = [];
        const processedKitIds = new Set<string>();

        for (const asset of assetsWithKitInfo) {
          const kit = asset.assetKits?.[0]?.kit ?? null;
          if (
            kit &&
            completeKitIds.includes(kit.id) &&
            !processedKitIds.has(kit.id)
          ) {
            completeKits.push({ id: kit.id, name: kit.name });
            processedKitIds.add(kit.id);
          } else if (!kit || !completeKitIds.includes(kit.id)) {
            standaloneAssets.push({ id: asset.id, title: asset.title });
          }
        }

        const hasKits = completeKits.length > 0;
        const hasAssets = standaloneAssets.length > 0;

        let itemsDescription = "";
        if (hasKits && hasAssets) {
          const kitContent = wrapKitsWithDataForNote(
            completeKits,
            "checked out"
          );
          const assetContent = wrapAssetsWithDataForNote(
            standaloneAssets,
            "checked out"
          );
          itemsDescription = `${assetContent} and ${kitContent}`;
        } else if (hasKits) {
          const kitContent = wrapKitsWithDataForNote(
            completeKits,
            "checked out"
          );
          itemsDescription = kitContent;
        } else if (hasAssets) {
          const assetContent = wrapAssetsWithDataForNote(
            standaloneAssets,
            "checked out"
          );
          itemsDescription = assetContent;
        }

        const updatedBookingForNote = await tx.booking.findUniqueOrThrow({
          where: { id },
          include: {
            bookingAssets: { include: { asset: true } },
            custodianUser: true,
            custodianTeamMember: true,
            _count: { select: { bookingAssets: true } },
          },
        });

        const statusNote = bookingStatusChanged
          ? ` and checked out the booking (status changed to ${
              isExpired ? "Overdue" : "Ongoing"
            })`
          : "";

        const qtyPerAsset = buildQtyPerAssetCheckoutFragment(qtySummaries);

        const qtyOnlyCheckout =
          individualToFlip.length === 0 &&
          completeKits.length === 0 &&
          qtyPerAsset !== "";
        const itemsBody = qtyOnlyCheckout
          ? qtyPerAsset
          : `${itemsDescription}${qtyPerAsset ? ` — qty: ${qtyPerAsset}` : ""}`;

        await createSystemBookingNote(
          {
            bookingId: id,
            organizationId,
            content: `${wrapUserLinkForNote(
              user!
            )} performed a partial check-out: ${itemsBody}${statusNote}${bookingMethodClause(
              provenance,
              dispositions
                .filter((d) => assetIdsToCheckOut.includes(d.assetId))
                .map((d) => d.bookingAssetId)
            )}.`,
          },
          tx
        );

        const overrideNotes: Array<{ content: string; bookingId: string }> = [];
        for (const reservation of overriddenReservations.values()) {
          const takenNow = reservation.assets.filter((asset) =>
            assetIdsToCheckOut.includes(asset.id)
          );
          if (takenNow.length === 0) continue;

          const { currentBookingNote, reservedBookingNote } =
            buildOverriddenReservationNotes(
              { ...reservation, assets: takenNow },
              { id, name: bookingFound.name }
            );

          overrideNotes.push(
            { bookingId: id, content: currentBookingNote },
            { bookingId: reservation.id, content: reservedBookingNote }
          );
        }
        await createSystemBookingNotes(
          { notes: overrideNotes, organizationId },
          tx
        );

        const uniqueBookingAssetIds = [
          ...new Set(
            updatedBookingForNote.bookingAssets.map((ba) => ba.asset.id)
          ),
        ];
        const remainingByBookingAsset =
          await computeBookingAssetsRemainingToCheckOut(
            tx,
            id,
            uniqueBookingAssetIds
          );
        let remainingAssetCount = 0;
        for (const assetId of uniqueBookingAssetIds) {
          if ((remainingByBookingAsset.get(assetId) ?? 0) > 0) {
            remainingAssetCount += 1;
          }
        }

        return {
          booking: updatedBookingForNote,
          checkedOutAssetCount: assetIdsToCheckOut.length,
          remainingAssetCount,
          isComplete: remainingAssetCount === 0,
          bookingStatusChanged,
          qtySummaries,
          individualAssetIds: individualToFlip,
        };
      },
      { timeout: 15000 }
    );

    try {
      const actorLink = wrapUserLinkForNote({ ...user, id: userId });
      const bookingLink = wrapLinkForNote(
        `/bookings/${result.booking.id}`,
        result.booking.name
      );

      for (const summary of result.qtySummaries) {
        const assetWithCount = wrapAssetWithCountForNote(
          {
            id: summary.assetId,
            title: summary.title,
            type: summary.type,
            unitOfMeasure: summary.unitOfMeasure,
          },
          summary.checkedOut
        );
        const remainingFragment =
          summary.remainingAfter > 0
            ? ` (${
                formatUnitCount(
                  { type: summary.type, unitOfMeasure: summary.unitOfMeasure },
                  summary.remainingAfter
                ) ?? String(summary.remainingAfter)
              } still booked)`
            : "";

        await createNotes({
          content: `${actorLink} checked out ${assetWithCount} on ${bookingLink}${remainingFragment}.`,
          type: "UPDATE",
          userId,
          assetIds: [summary.assetId],
          organizationId,
        });
      }
    } catch (noteError) {
      Logger.error(
        new ShelfError({
          cause: noteError,
          message: "Failed to write partial check-out activity notes",
          label,
          additionalData: { userId, bookingId: id },
        })
      );
    }

    if (result.bookingStatusChanged) {
      await recordBookingStatusChangedEvent({
        organizationId,
        bookingId: id,
        userId,
        fromStatus: BookingStatus.RESERVED,
        toStatus: result.booking.status,
      });

      await cancelScheduler(bookingFound);

      const effectiveTo = bookingFound.to;
      if (!isExpired && effectiveTo) {
        await scheduleCheckinReminderForBooking(
          { id: bookingFound.id, to: effectiveTo },
          hints,
          organizationId,
          userId
        );
      }
    }

    const {
      bookingStatusChanged: _ignored,
      qtySummaries: _qty,
      individualAssetIds: _individual,
      ...publicResult
    } = result;
    return publicResult;
  } catch (cause) {
    throw new ShelfError({
      cause,
      label,
      message: isLikeShelfError(cause)
        ? cause.message
        : "Something went wrong while partially checking out booking.",
    });
  }
}

export type KitSliceSpec = {
  assetId: string;
  assetKitId: string;
  kitId: string;
  quantity: number;
};

export type ScannedKitSliceSpec = Omit<KitSliceSpec, "quantity"> & {
  quantity?: number;
};

export async function buildKitSlicesForBooking({
  kitIds,
  organizationId,
  existingAssetKitIds,
  kitIdsOnBooking,
}: {
  kitIds: string[];
  organizationId: string;
  existingAssetKitIds?: Set<string>;
  kitIdsOnBooking?: Set<string>;
}): Promise<KitSliceSpec[]> {
  if (kitIds.length === 0) return [];

  let assetKits: Array<{
    id: string;
    assetId: string;
    quantity: number;
    kitId: string;
  }>;
  try {
    assetKits = await db.assetKit.findMany({
      where: {
        kitId: { in: kitIds },
        organizationId,
        asset: { archivedAt: null },
      },
      select: { id: true, assetId: true, quantity: true, kitId: true },
    });
  } catch (cause) {
    throw new ShelfError({
      cause,
      message:
        "Something went wrong while resolving kit contents for the booking.",
      additionalData: { kitIds, organizationId },
      label,
    });
  }

  const kitIdsWithActiveMembers = new Set(assetKits.map((ak) => ak.kitId));
  const kitIdsWithoutActiveMembers = kitIds.filter(
    (kitId) =>
      !kitIdsWithActiveMembers.has(kitId) && !kitIdsOnBooking?.has(kitId)
  );
  if (kitIdsWithoutActiveMembers.length > 0) {
    await assertKitsHaveActiveAssets(db, {
      kitIds: kitIdsWithoutActiveMembers,
      organizationId,
      action: "booking",
    });
  }

  return assetKits
    .filter((ak) => !existingAssetKitIds?.has(ak.id))
    .map((ak) => ({
      assetId: ak.assetId,
      assetKitId: ak.id,
      kitId: ak.kitId,
      quantity: ak.quantity,
    }));
}

export async function countArchivedKitMembers({
  kitIds,
  organizationId,
  existingAssetKitIds,
}: {
  kitIds: string[];
  organizationId: string;
  existingAssetKitIds?: ReadonlySet<string>;
}): Promise<number> {
  if (kitIds.length === 0) return 0;
  return db.assetKit.count({
    where: {
      ...(existingAssetKitIds && existingAssetKitIds.size > 0
        ? { id: { notIn: [...existingAssetKitIds] } }
        : {}),
      kitId: { in: kitIds },
      organizationId,
      asset: { archivedAt: { not: null } },
    },
  });
}

export async function updateBookingAssets({
  id,
  organizationId,
  assetIds,
  kitIds,
  userId,
  quantities,
  kitSlices,
  skipBookingNote,
  access,
  hints,
}: Pick<Booking, "id" | "organizationId"> & {
  access: RoleAccess;
  hints?: ClientHint;
  assetIds: Asset["id"][];
  kitIds?: Kit["id"][];
  userId?: User["id"];
  quantities?: Record<string, number>;
  kitSlices?: KitSliceSpec[];
  skipBookingNote?: boolean;
}) {
  try {
    const { booking, addedAssetIds } = await assetBatchTx(async (tx) => {
      const b = await tx.booking.findUniqueOrThrow({
        where: { id, organizationId },
        select: {
          id: true,
          name: true,
          status: true,
          from: true,
          to: true,
        },
      });

      const lockedStatus = await lockBookingForStatusCheck(
        tx,
        id,
        organizationId
      );
      assertBookingIsOpen({
        status: lockedStatus,
        operation: "change the items on",
        bookingId: id,
      });
      assertCanAddBookingItems({ access, bookingStatus: lockedStatus });

      const slices = kitSlices ?? [];

      const uniqueAssetIds = [
        ...new Set([...assetIds, ...slices.map((s) => s.assetId)]),
      ];

      await lockAssetsForArchiveGuard(tx, uniqueAssetIds, organizationId);
      await assertAssetsAreNotArchived(
        { assetIds: uniqueAssetIds, organizationId, actorUserId: userId },
        tx
      );

      const validAssets = await tx.asset.findMany({
        where: { id: { in: uniqueAssetIds }, organizationId, archivedAt: null },
        select: {
          id: true,
          type: true,
          title: true,
          unitOfMeasure: true,
          assetModelId: true,
        },
      });
      const validAssetIds = validAssets.map((a) => a.id);

      if (validAssetIds.length === 0) {
        throw new ShelfError({
          cause: null,
          message:
            "None of the selected assets exist. They may have been deleted.",
          label,
          shouldBeCaptured: false,
          status: 400,
        });
      }

      if (validAssetIds.length !== uniqueAssetIds.length) {
        throw new ShelfError({
          cause: null,
          message:
            "Some of the selected assets no longer exist. Please reload and try again.",
          label,
          shouldBeCaptured: false,
          status: 400,
        });
      }

      const kitIdByAssetKitId = await assertAssetKitsBelongToOrg(
        { assetKitIds: slices.map((s) => s.assetKitId), organizationId },
        tx
      );

      const kitSliceAssetIds = new Set(slices.map((s) => s.assetId));
      const individualKitSliceAssetIds = [...kitSliceAssetIds].filter(
        (assetId) =>
          validAssets.some(
            (a) => a.id === assetId && a.type === AssetType.INDIVIDUAL
          )
      );
      const individualKitOverlapAssetIds = new Set(
        individualKitSliceAssetIds.filter((assetId) =>
          assetIds.includes(assetId)
        )
      );

      const existingStandaloneIndividualAssetIds = new Set<string>(
        individualKitSliceAssetIds.length > 0
          ? (
              await tx.bookingAsset.findMany({
                where: {
                  bookingId: id,
                  assetKitId: null,
                  assetId: { in: individualKitSliceAssetIds },
                },
                select: { assetId: true },
              })
            ).map((row) => row.assetId)
          : []
      );
      const effectiveSlices = slices.filter(
        (s) => !existingStandaloneIndividualAssetIds.has(s.assetId)
      );

      const standaloneAssetIds = [...new Set(assetIds)].filter(
        (assetId) => !individualKitOverlapAssetIds.has(assetId)
      );
      const standaloneQuantities = standaloneAssetIds.map(
        (assetId) => quantities?.[assetId] ?? 1
      );

      const kitAssetIds = effectiveSlices.map((s) => s.assetId);
      const kitQuantities = effectiveSlices.map((s) => s.quantity);
      const kitAssetKitIds = effectiveSlices.map((s) => s.assetKitId);
      const kitSourceKitIds = effectiveSlices.map(
        (s) => kitIdByAssetKitId.get(s.assetKitId) ?? null
      );

      const addedAssetIds = [
        ...new Set([...standaloneAssetIds, ...kitAssetIds]),
      ];

      if (
        (ACTIVE_BOOKING_STATUSES as readonly BookingStatus[]).includes(b.status)
      ) {
        const qtAssetIds = new Set(
          validAssets
            .filter((asset) => isQuantityTracked(asset))
            .map((a) => a.id)
        );

        if (qtAssetIds.size > 0) {
          const requestedQtyByAssetId = new Map<string, number>();
          standaloneAssetIds.forEach((assetId, index) => {
            if (!qtAssetIds.has(assetId)) return;
            requestedQtyByAssetId.set(
              assetId,
              (requestedQtyByAssetId.get(assetId) ?? 0) +
                standaloneQuantities[index]
            );
          });

          if (requestedQtyByAssetId.size > 0) {
            const assetById = new Map(validAssets.map((a) => [a.id, a]));
            const affectedAssetIds = Array.from(
              requestedQtyByAssetId.keys()
            ).sort();

            await lockEveryAssetForQuantityUpdate(
              tx,
              affectedAssetIds,
              organizationId
            );

            const existingStandalone = await tx.bookingAsset.groupBy({
              by: ["assetId"],
              where: {
                bookingId: id,
                assetId: { in: affectedAssetIds },
                assetKitId: null,
              },
              _sum: { quantity: true },
            });
            const currentQtyByAssetId = new Map<string, number>(
              existingStandalone.map(
                (row: {
                  assetId: string;
                  _sum: { quantity: number | null };
                }) => [row.assetId, row._sum.quantity ?? 0]
              )
            );

            await assertAssetQuantitiesAvailable(
              affectedAssetIds.map((assetId) => ({
                assetId,
                requestedQuantity: requestedQtyByAssetId.get(assetId) ?? 0,
                currentQuantity: currentQtyByAssetId.get(assetId) ?? 0,
                assetTitle: assetById.get(assetId)?.title ?? "",
                unitOfMeasure: assetById.get(assetId)?.unitOfMeasure,
              })),
              {
                organizationId,
                tx,
                window: b.from && b.to ? { from: b.from, to: b.to } : null,
                excludeBookingId: id,
              }
            );
          }
        }
      }

      const preExistingRows: Array<{
        assetId: string;
        assetKitId: string | null;
      }> =
        addedAssetIds.length > 0
          ? await tx.bookingAsset.findMany({
              where: { bookingId: id, assetId: { in: addedAssetIds } },
              select: { assetId: true, assetKitId: true },
            })
          : [];

      const preExistingStandaloneAssetIds = new Set<string>(
        preExistingRows
          .filter((row) => row.assetKitId === null)
          .map((row) => row.assetId)
      );

      const preExistingAssetKitIds = new Set<string>(
        preExistingRows
          .map((row) => row.assetKitId)
          .filter((assetKitId): assetKitId is string => assetKitId !== null)
      );

      const newlyStandaloneAssetIds = new Set<string>(
        standaloneAssetIds.filter(
          (assetId: string) => !preExistingStandaloneAssetIds.has(assetId)
        )
      );

      const individualAssetIds = new Set<string>(
        validAssets
          .filter((asset) => asset.type === AssetType.INDIVIDUAL)
          .map((asset) => asset.id)
      );
      const arrivalRowByAssetId = new Map<string, string | null>();
      for (const assetId of newlyStandaloneAssetIds) {
        arrivalRowByAssetId.set(assetId, null);
      }
      for (const slice of effectiveSlices) {
        if (preExistingAssetKitIds.has(slice.assetKitId)) continue;
        if (!individualAssetIds.has(slice.assetId)) continue;
        if (arrivalRowByAssetId.has(slice.assetId)) continue;
        arrivalRowByAssetId.set(slice.assetId, slice.assetKitId);
      }

      await assertModelUnitsNotReservedElsewhere({
        assets: validAssets.filter(
          (asset) =>
            arrivalRowByAssetId.has(asset.id) &&
            asset.type === AssetType.INDIVIDUAL
        ),
        bookingId: id,
        bookingStatus: lockedStatus,
        organizationId,
        from: b.from,
        to: b.to,
        tx,
        hints,
        userId,
        revealOtherBookings: access.bookings.seeAll,
      });

      await Promise.all([
        standaloneAssetIds.length > 0
          ? tx.$executeRaw`
              INSERT INTO "BookingAsset" ("id", "assetId", "bookingId", "quantity", "assetKitId")
              SELECT gen_random_uuid()::text, unnest(${standaloneAssetIds}::text[]), ${id}, unnest(${standaloneQuantities}::int[]), NULL
              ON CONFLICT ("bookingId", "assetId") WHERE "assetKitId" IS NULL DO UPDATE SET quantity = EXCLUDED.quantity
            `
          : Promise.resolve(),
        kitAssetIds.length > 0
          ? tx.$executeRaw`
              INSERT INTO "BookingAsset" ("id", "assetId", "bookingId", "quantity", "assetKitId", "sourceKitId")
              SELECT gen_random_uuid()::text, unnest(${kitAssetIds}::text[]), ${id}, unnest(${kitQuantities}::int[]), unnest(${kitAssetKitIds}::text[]), unnest(${kitSourceKitIds}::text[])
              ON CONFLICT ("bookingId", "assetKitId") WHERE "assetKitId" IS NOT NULL DO NOTHING
            `
          : Promise.resolve(),
        tx.booking.update({
          where: { id },
          data: { updatedAt: new Date() },
        }),
      ]);

      if (addedAssetIds.length > 0) {
        const assetTypeRows = await tx.asset.findMany({
          where: {
            id: { in: addedAssetIds },
            organizationId,
            archivedAt: null,
          },
          select: {
            id: true,
            type: true,
            unitOfMeasure: true,
            title: true,
            assetModelId: true,
          },
        });
        const assetTypeById = new Map(assetTypeRows.map((a) => [a.id, a]));

        const fulfilledRequestIdByAssetId = await fulfilModelRequestsForAssets({
          bookingId: b.id,
          assets: assetTypeRows.filter((asset: { id: string }) =>
            arrivalRowByAssetId.has(asset.id)
          ),
          organizationId,
          userId,
          tx,
        });

        for (const [assetId, requestId] of fulfilledRequestIdByAssetId) {
          const arrivalAssetKitId = arrivalRowByAssetId.get(assetId) ?? null;
          await tx.$executeRaw`
            UPDATE "BookingAsset" SET "bookingModelRequestId" = ${requestId}
            WHERE "id" = (
              SELECT "id" FROM "BookingAsset"
              WHERE "bookingId" = ${b.id}
                AND "assetId" = ${assetId}
                AND "assetKitId" IS NOT DISTINCT FROM ${arrivalAssetKitId}::text
                AND "bookingModelRequestId" IS NULL
              LIMIT 1
            )
          `;
        }

        const addedQtyByAssetId = new Map<string, number>();
        for (const sid of standaloneAssetIds) {
          addedQtyByAssetId.set(
            sid,
            (addedQtyByAssetId.get(sid) ?? 0) + (quantities?.[sid] ?? 1)
          );
        }
        for (const slice of slices) {
          addedQtyByAssetId.set(
            slice.assetId,
            (addedQtyByAssetId.get(slice.assetId) ?? 0) + slice.quantity
          );
        }

        const assetsGainingAKitSlice = new Set<string>(
          effectiveSlices
            .filter((slice) => !preExistingAssetKitIds.has(slice.assetKitId))
            .map((slice) => slice.assetId)
        );

        const newlyAddedAssetIds = addedAssetIds.filter(
          (assetId: string) =>
            newlyStandaloneAssetIds.has(assetId) ||
            assetsGainingAKitSlice.has(assetId)
        );

        await recordEvents(
          newlyAddedAssetIds.map((assetId: string) => {
            const asset = assetTypeById.get(assetId);
            return {
              organizationId,
              actorUserId: userId ?? null,
              action: "BOOKING_ASSETS_ADDED" as const,
              entityType: "BOOKING" as const,
              entityId: b.id,
              bookingId: b.id,
              assetId,
              meta: asset
                ? assetQtyMeta(asset, addedQtyByAssetId.get(assetId))
                : {},
            };
          }),
          tx
        );
      }

      return { booking: b, addedAssetIds };
    });

    if (!skipBookingNote && (!kitIds || kitIds.length === 0)) {
      try {
        const assets = await assetDb.findMany({
          where: {
            id: { in: addedAssetIds },
            organizationId,
            archivedAt: null,
          },
          select: {
            id: true,
            title: true,
            type: true,
            unitOfMeasure: true,
          },
        });

        const assetContent =
          assets.length === 1 && assets[0].title && assets[0].type
            ? wrapAssetWithCountForNote(
                assets[0],
                quantities?.[assets[0].id] ?? 1
              )
            : wrapAssetsWithDataForNote(assets, "added");

        if (userId) {
          const user = await getUserByID(userId, {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              displayName: true,
            } satisfies Prisma.UserSelect,
          });
          await createSystemBookingNote({
            bookingId: booking.id,
            organizationId,
            content: `${wrapUserLinkForNote(
              user
            )} added ${assetContent} to the booking.`,
          });
        } else {
          await createSystemBookingNote({
            bookingId: booking.id,
            organizationId,
            content: `${assetContent} added to the booking.`,
          });
        }
      } catch (noteError) {
        Logger.error(
          new ShelfError({
            cause: noteError,
            message: "Failed to create booking note after asset update",
            label,
            shouldBeCaptured: false,
          })
        );
      }
    }

    return booking;
  } catch (cause) {
    throw new ShelfError({
      cause,
      label,
      message: isLikeShelfError(cause)
        ? cause.message
        : "Something went wrong while updating booking assets.",
    });
  }
}

export async function createKitBookingNote({
  bookingId,
  organizationId,
  kitIds,
  kits = [],
  userId,
  action = "added",
}: {
  bookingId: string;
  organizationId: string;
  kitIds: string[];
  kits?: Array<{ id: string; name: string }>;
  userId?: string;
  action?: string;
}) {
  const kitContent =
    kits.length > 0
      ? wrapKitsWithDataForNote(kits, action)
      : wrapKitsForNote(kitIds, action);

  if (userId) {
    const user = await getUserByID(userId, {
      select: {
        id: true,
        firstName: true,
        lastName: true,
        displayName: true,
      } satisfies Prisma.UserSelect,
    });
    await createSystemBookingNote({
      bookingId,
      organizationId,
      content: `${wrapUserLinkForNote(
        user
      )} ${action} ${kitContent} to the booking.`,
    });
  } else {
    await createSystemBookingNote({
      bookingId,
      organizationId,
      content: `${kitContent} ${action} to the booking.`,
    });
  }
}

export async function archiveBooking({
  id,
  organizationId,
  userId,
  discardDraft = false,
}: Pick<Booking, "id" | "organizationId"> & {
  userId?: string;
  discardDraft?: boolean;
}) {
  try {
    const booking = await bookingDb
      .findUniqueOrThrow({
        where: { id, organizationId },
        select: {
          id: true,
          status: true,
          approvedAt: true,
          to: true,
          activeSchedulerReference: true,
        },
      })
      .catch((cause) => {
        throw new ShelfError({
          cause,
          label,
          title: "Not found",
          message:
            "Booking not found, are you sure it exists in current workspace?",
          shouldBeCaptured: !isNotFoundError(cause),
        });
      });

    if (discardDraft) {
      if (booking.status !== BookingStatus.DRAFT) {
        throw new ShelfError({
          cause: null,
          label,
          status: 400,
          shouldBeCaptured: false,
          message: "Only draft bookings can be discarded.",
        });
      }
    } else if (
      !isBookingArchivable({ status: booking.status, to: booking.to })
    ) {
      throw new ShelfError({
        cause: null,
        label,
        message:
          "This booking can't be archived. Only completed bookings, or reserved bookings whose end date has passed, can be archived.",
      });
    }

    const archivedWithoutCheckin =
      booking.status === BookingStatus.RESERVED ||
      booking.status === BookingStatus.DRAFT;

    const updatedBooking = await bookingDb
      .update({
        where: { id: booking.id, status: booking.status },
        data: {
          status: BookingStatus.ARCHIVED,
          ...(archivedWithoutCheckin ? { archivedWithoutCheckin: true } : {}),
        },
      })
      .catch(() => null);

    if (!updatedBooking) {
      throw new ShelfError({
        cause: null,
        label,
        message:
          "This booking's status changed before it could be archived. Please refresh and try again.",
      });
    }

    await cancelScheduler(booking);

    await createStatusTransitionNote({
      bookingId: updatedBooking.id,
      organizationId,
      fromStatus: booking.status,
      toStatus: BookingStatus.ARCHIVED,
      userId,
      custodianUserId: updatedBooking.custodianUserId || undefined,
      fromPendingApproval: (
        await pendingApprovalBookingIds({ organizationId, bookings: [booking] })
      ).has(booking.id),
    });

    await recordEvent({
      organizationId,
      actorUserId: userId ?? null,
      action: "BOOKING_ARCHIVED",
      entityType: "BOOKING",
      entityId: updatedBooking.id,
      bookingId: updatedBooking.id,
    });

    return updatedBooking;
  } catch (cause) {
    throw new ShelfError({
      cause,
      label,
      message: isLikeShelfError(cause)
        ? cause.message
        : "Something went wrong while archiving the booking. Please try again.",
    });
  }
}

export async function cancelBooking({
  id,
  organizationId,
  hints,
  userId,
  cancellationReason,
}: Pick<Booking, "id" | "organizationId"> & {
  hints: ClientHint;
  userId?: string;
  cancellationReason?: string;
}) {
  try {
    const bookingFound = await bookingDb
      .findUniqueOrThrow({
        where: { id, organizationId },
        select: {
          id: true,
          status: true,
          approvedAt: true,
          bookingAssets: {
            include: {
              asset: {
                select: {
                  id: true,
                  type: true,
                  assetKits: { select: { kitId: true } },
                },
              },
            },
          },
        },
      })
      .catch((cause) => {
        throw new ShelfError({
          cause,
          label,
          message:
            "Booking not found. Are you sure it exists in current workspace?",
          shouldBeCaptured: !isNotFoundError(cause),
        });
      });

    const cancelAssets = bookingFound.bookingAssets.map((ba) => ba.asset);

    const allowedStatusForCancel: BookingStatus[] = [
      BookingStatus.ONGOING,
      BookingStatus.OVERDUE,
      BookingStatus.RESERVED,
    ];

    if (!allowedStatusForCancel.includes(bookingFound.status)) {
      throw new ShelfError({
        cause: null,
        label,
        message: "Booking cannot be cancelled at the current state.",
        status: 400,
        shouldBeCaptured: false,
        additionalData: { bookingId: id, status: bookingFound.status },
      });
    }

    const kitIds = await getKitIdsToAcquire({
      slices: bookingFound.bookingAssets,
      organizationId,
    });
    const hasKits = kitIds.length > 0;

    const booking = await db.$transaction(async (tx) => {
      if (bookingFound.status !== BookingStatus.RESERVED) {
        await reconcileAssetStatusForBookingExit({
          tx,
          assetIds: cancelAssets.map((a) => a.id),
          excludeBookingIds: [bookingFound.id],
          organizationId,
        });

        if (hasKits) {
          await releaseCheckedOutKits(tx, {
            kitIds,
            organizationId,
            excludeBookingIds: [bookingFound.id],
          });
        }
      }

      return tx.booking.update({
        where: { id: bookingFound.id },
        data: { status: BookingStatus.CANCELLED, cancellationReason },
        include: {
          bookingAssets: true,
          ...BOOKING_INCLUDE_FOR_EMAIL,
        },
      });
    });

    await cancelScheduler(booking);

    const recipients = await getBookingNotificationRecipients({
      booking,
      eventType: "CANCEL",
      organizationId: booking.organizationId,
      editorUserId: userId,
    });

    if (recipients.length > 0) {
      const custodian = booking.custodianUser
        ? resolveUserDisplayName(booking.custodianUser)
        : booking.custodianTeamMember?.name ?? "";

      const actor = await resolveBookingEmailActor({
        userId,
        label: "Cancelled by",
      });

      await sendBookingEmailToAllRecipients({
        eventType: "CANCEL",
        recipients,
        booking,
        buildText: (textArgs) =>
          cancelledBookingEmailContent({
            ...textArgs,
            bookingName: booking.name,
            assetsCount: booking._count.bookingAssets,
            custodian,
            from: booking.from!,
            to: booking.to!,
            bookingId: booking.id,
            customEmailFooter: booking.organization.customEmailFooter,
            cancellationReason: cancellationReason || undefined,
          }),
        buildHeading: () =>
          `Your booking has been cancelled: "${booking.name}"`,
        hints,
        actor,
        actorUserId: userId,
        templateProps: {
          cancellationReason: cancellationReason || undefined,
        },
      });
    }

    await createStatusTransitionNote({
      bookingId: booking.id,
      organizationId,
      fromStatus: bookingFound.status,
      toStatus: BookingStatus.CANCELLED,
      userId,
      custodianUserId: booking.custodianUserId || undefined,
      fromPendingApproval: (
        await pendingApprovalBookingIds({
          organizationId,
          bookings: [bookingFound],
        })
      ).has(bookingFound.id),
    });

    await recordEvent({
      organizationId,
      actorUserId: userId ?? null,
      action: "BOOKING_CANCELLED",
      entityType: "BOOKING",
      entityId: booking.id,
      bookingId: booking.id,
      meta: cancellationReason ? { cancellationReason } : undefined,
    });

    return booking;
  } catch (cause) {
    throw new ShelfError({
      cause,
      label,
      message: isLikeShelfError(cause)
        ? cause.message
        : "Something went wrong while cancelling the booking, please try again.",
      additionalData: isLikeShelfError(cause)
        ? cause.additionalData
        : undefined,
    });
  }
}

export async function getPendingApprovalCount({
  organizationId,
  userId,
  roles,
  settings,
}: {
  organizationId: Organization["id"];
  userId: User["id"];
  roles: OrganizationRoles[];
  settings: Partial<BookingApprovalSwitches> | null | undefined;
}): Promise<number> {
  if (!isBookingApprovalEnabled(settings)) return 0;
  try {
    const mayApprove = await hasPermission({
      organizationId,
      userId,
      roles,
      workspace: null,
      entity: PermissionEntity.booking,
      action: PermissionAction.approve,
    });
    if (!mayApprove) return 0;
    return await bookingDb.count({
      where: {
        organizationId,
        status: BookingStatus.RESERVED,
        approvedAt: null,
        to: { gte: new Date() },
      },
    });
  } catch (cause) {
    Logger.error(
      new ShelfError({
        cause,
        message: "Could not count the booking requests waiting.",
        label,
        additionalData: { organizationId, userId },
      })
    );
    return 0;
  }
}

export async function approveBooking({
  id,
  organizationId,
  userId,
  hints,
  reviewedVersion,
}: Pick<Booking, "id" | "organizationId"> & {
  userId: User["id"];
  hints: ClientHint;
  reviewedVersion: string;
}) {
  try {
    const [settings, bookingFound] = await Promise.all([
      db.bookingSettings.findUnique({
        where: { organizationId },
        select: BOOKING_APPROVAL_SWITCHES_SELECT,
      }),
      bookingDb
        .findUniqueOrThrow({
          where: { id, organizationId },
          select: {
            id: true,
            status: true,
            approvedAt: true,
            to: true,
          },
        })
        .catch((cause) => {
          throw new ShelfError({
            cause,
            label,
            message:
              "Booking not found, are you sure it exists in current workspace?",
            shouldBeCaptured: !isNotFoundError(cause),
          });
        }),
    ]);

    if (!isBookingApprovalEnabled(settings)) {
      throw new ShelfError({
        cause: null,
        label,
        status: 400,
        shouldBeCaptured: false,
        message:
          "This workspace does not require booking approval, so there is nothing to approve.",
      });
    }

    if (bookingFound.status !== BookingStatus.RESERVED) {
      throw new ShelfError({
        cause: null,
        label,
        status: 400,
        shouldBeCaptured: false,
        message: `Only reserved bookings can be approved. This booking is ${bookingFound.status.toLowerCase()}.`,
        additionalData: { bookingId: id, status: bookingFound.status },
      });
    }

    if (bookingFound.approvedAt !== null) {
      throw new ShelfError({
        cause: null,
        label,
        status: 400,
        shouldBeCaptured: false,
        message: "This booking request has already been approved.",
        additionalData: { bookingId: id },
      });
    }

    if (bookingFound.to < new Date()) {
      throw new ShelfError({
        cause: null,
        label,
        status: 400,
        shouldBeCaptured: false,
        message:
          "This booking request ended before it was approved. Cancel it, or send it back to draft so new dates can be picked.",
        additionalData: { bookingId: id },
      });
    }

    const approver = await getUserByID(userId, {
      select: { id: true, ...USER_NAME_SELECT } satisfies Prisma.UserSelect,
    });

    const approvedBooking = await db
      .$transaction(async (tx) => {
        await lockBookingForStatusCheck(tx, bookingFound.id, organizationId);
        const currentVersion = await readBookingRequestVersion(tx, {
          bookingId: bookingFound.id,
          organizationId,
        });
        if (currentVersion !== reviewedVersion) {
          throw new ShelfError({
            cause: null,
            label,
            status: 400,
            shouldBeCaptured: false,
            message:
              "This booking request changed since you opened it. Reload it and review it again before approving.",
            additionalData: { bookingId: id },
          });
        }
        const updated = await tx.booking.update({
          where: {
            id: bookingFound.id,
            status: BookingStatus.RESERVED,
            approvedAt: null,
          },
          data: {
            approvedAt: new Date(),
            approvedBy: { connect: { id: userId } },
          },
          include: BOOKING_INCLUDE_FOR_EMAIL,
        });

        await createSystemBookingNote(
          {
            bookingId: updated.id,
            organizationId,
            content: `${wrapUserLinkForNote({
              ...approver,
              id: userId,
            })} approved the booking request${approvalStatusClause()}`,
          },
          tx
        );
        await recordEvent(
          {
            organizationId,
            actorUserId: userId,
            action: "BOOKING_APPROVED",
            entityType: "BOOKING",
            entityId: updated.id,
            bookingId: updated.id,
          },
          tx
        );

        return updated;
      })
      .catch((cause: unknown) => {
        if (isNotFoundError(cause)) return null;
        throw cause;
      });

    if (!approvedBooking) {
      throw new ShelfError({
        cause: null,
        label,
        message:
          "This booking changed or was approved by someone else just now. Please refresh to see its current state.",
        additionalData: { bookingId: id, organizationId },
        shouldBeCaptured: false,
        status: 400,
      });
    }

    try {
      const recipients = await getBookingNotificationRecipients({
        booking: approvedBooking,
        eventType: "APPROVED",
        organizationId,
        editorUserId: userId,
      });

      if (recipients.length > 0) {
        const custodian = approvedBooking.custodianUser
          ? resolveUserDisplayName(approvedBooking.custodianUser)
          : approvedBooking.custodianTeamMember?.name ?? "";

        const actor = await resolveBookingEmailActor({
          userId,
          label: "Approved by",
        });

        await sendBookingEmailToAllRecipients({
          eventType: "APPROVED",
          recipients,
          booking: approvedBooking,
          buildText: (textArgs) =>
            bookingApprovedEmailContent({
              ...textArgs,
              bookingName: approvedBooking.name,
              assetsCount: approvedBooking._count.bookingAssets,
              custodian,
              from: approvedBooking.from!,
              to: approvedBooking.to!,
              bookingId: approvedBooking.id,
              customEmailFooter: approvedBooking.organization.customEmailFooter,
            }),
          buildHeading: () =>
            `Booking request approved for ${custodian}: "${approvedBooking.name}"`,
          hints,
          actor,
          actorUserId: userId,
        });
      }
    } catch (cause) {
      Logger.error(
        new ShelfError({
          cause,
          message:
            "Failed to send the booking-approved notification emails. The booking itself was approved successfully.",
          additionalData: { bookingId: approvedBooking.id, organizationId },
          label,
        })
      );
    }

    return approvedBooking;
  } catch (cause) {
    throw new ShelfError({
      cause,
      label,
      message: isLikeShelfError(cause)
        ? cause.message
        : "Something went wrong while approving the booking.",
    });
  }
}

export async function revertBookingToDraft({
  id,
  organizationId,
  userId,
  hints,
  reason,
}: Pick<Booking, "id" | "organizationId"> & {
  userId?: User["id"];
  hints: ClientHint;
  reason?: string;
}) {
  try {
    const booking = await bookingDb
      .findUniqueOrThrow({
        where: { id, organizationId },
        select: { id: true, status: true, approvedAt: true },
      })
      .catch((cause) => {
        throw new ShelfError({
          cause,
          label,
          message:
            "Booking not found, are you sure the booking exists in current workspace?",
          shouldBeCaptured: !isNotFoundError(cause),
        });
      });

    if (booking.status !== BookingStatus.RESERVED) {
      throw new ShelfError({
        cause: null,
        label,
        message: "Booking can be reverted to draft only for reserved state.",
        status: 400,
        shouldBeCaptured: false,
      });
    }

    const draftBooking = await bookingDb
      .update({
        where: { id: booking.id, status: BookingStatus.RESERVED },
        data: {
          status: BookingStatus.DRAFT,
          approvedAt: null,
          approvedById: null,
        },
        include: BOOKING_INCLUDE_FOR_EMAIL,
      })
      .catch((cause: unknown) => {
        if (isNotFoundError(cause)) {
          throw new ShelfError({
            cause: null,
            label,
            message:
              "This booking's status changed before it could be reverted to draft. Please refresh and try again.",
            status: 400,
            shouldBeCaptured: false,
            additionalData: { id, organizationId },
          });
        }
        throw cause;
      });

    const fromPendingApproval = (
      await pendingApprovalBookingIds({ organizationId, bookings: [booking] })
    ).has(booking.id);
    if (userId) {
      await createStatusTransitionNote({
        bookingId: draftBooking.id,
        organizationId,
        fromStatus: booking.status,
        toStatus: BookingStatus.DRAFT,
        userId,
        custodianUserId: draftBooking.custodianUserId || undefined,
        fromPendingApproval,
      });
    } else {
      await createStatusTransitionNote({
        bookingId: draftBooking.id,
        organizationId,
        fromStatus: booking.status,
        toStatus: BookingStatus.DRAFT,
        custodianUserId: draftBooking.custodianUserId || undefined,
        fromPendingApproval,
      });
    }

    await cancelScheduler(draftBooking);

    try {
      const recipients = await getBookingNotificationRecipients({
        booking: draftBooking,
        eventType: "REVERT_TO_DRAFT",
        organizationId,
        editorUserId: userId,
      });

      if (recipients.length > 0) {
        const custodian = draftBooking.custodianUser
          ? resolveUserDisplayName(draftBooking.custodianUser)
          : draftBooking.custodianTeamMember?.name ?? "";

        const actor = await resolveBookingEmailActor({
          userId,
          label: "Reverted by",
        });

        await sendBookingEmailToAllRecipients({
          eventType: "REVERT_TO_DRAFT",
          recipients,
          booking: draftBooking,
          buildText: (textArgs) =>
            revertedToDraftEmailContent({
              ...textArgs,
              bookingName: draftBooking.name,
              assetsCount: draftBooking._count.bookingAssets,
              custodian,
              from: draftBooking.from!,
              to: draftBooking.to!,
              bookingId: draftBooking.id,
              customEmailFooter: draftBooking.organization.customEmailFooter,
              reason,
            }),
          buildHeading: () =>
            `Your booking has been reverted to draft: "${draftBooking.name}"`,
          hints,
          actor,
          actorUserId: userId,
          templateProps: { revertReason: reason },
        });
      }
    } catch (cause) {
      Logger.error(
        new ShelfError({
          cause,
          message:
            "Failed to send the reverted-to-draft notification emails. The booking itself was reverted successfully.",
          additionalData: { bookingId: draftBooking.id, organizationId },
          label,
        })
      );
    }

    return draftBooking;
  } catch (cause) {
    throw new ShelfError({
      cause,
      label,
      message: isLikeShelfError(cause)
        ? cause.message
        : "Something went wrong while reverting the booking to draft.",
    });
  }
}

const END_DATE_CHANGE_COPY = {
  later: { verb: "extended", actorLabel: "Extended by", eventType: "EXTEND" },
  earlier: {
    verb: "shortened",
    actorLabel: "Shortened by",
    eventType: "SHORTEN",
  },
} as const satisfies Record<
  "later" | "earlier",
  {
    verb: string;
    actorLabel: BookingEmailActorLabel;
    eventType: BookingEventType;
  }
>;

export async function extendBooking({
  id,
  organizationId,
  newEndDate,
  hints,
  prefs,
  userId,
  access,
  roles,
}: Pick<Booking, "id" | "organizationId"> & {
  newEndDate: Date;
  hints: ClientHint;
  prefs?: ResolvedFormatPrefs;
  userId: string;
  access: RoleAccess;
  roles: OrganizationRoles[];
}) {
  try {
    const booking = await bookingDb
      .findUniqueOrThrow({
        where: { id, organizationId },
        select: {
          id: true,
          status: true,
          to: true,
          activeSchedulerReference: true,
          bookingAssets: {
            include: {
              asset: {
                select: {
                  id: true,
                  status: true,
                  type: true,
                  assetModelId: true,
                  title: true,
                  unitOfMeasure: true,
                },
              },
            },
          },
          from: true,
          creatorId: true,
          custodianUserId: true,
          partialCheckins: { select: { assetIds: true } },
        },
      })
      .catch((cause) => {
        throw new ShelfError({
          cause,
          label,
          message:
            "Booking not found. Are you sure it exists in the current workspace?",
          shouldBeCaptured: !isNotFoundError(cause),
        });
      });

    const canExtend = await hasPermission({
      userId,
      organizationId,
      roles,
      workspace: access.workspaceGrants,
      entity: PermissionEntity.booking,
      action: PermissionAction.extend,
    });
    if (!canExtend) {
      throw new ShelfError({
        cause: null,
        label: "Booking",
        message:
          "You are not authorized to change the end date of this booking.",
        status: 403,
        shouldBeCaptured: false,
      });
    }

    validateBookingOwnership({
      booking,
      userId,
      access,
      action: "change the end date of",
    });

    if (!isExtendableStatus(booking.status)) {
      throw new ShelfError({
        cause: null,
        label,
        message:
          "Changing the end date is not allowed for the current booking status.",
      });
    }

    const movesLater = newEndDate > booking.to;
    const copy = END_DATE_CHANGE_COPY[movesLater ? "later" : "earlier"];

    if (newEndDate <= booking.from) {
      throw new ShelfError({
        cause: null,
        label,
        message: "The new end date must be after the booking start.",
        status: 400,
        shouldBeCaptured: false,
      });
    }

    if (newEndDate <= new Date()) {
      throw new ShelfError({
        cause: null,
        label,
        message: "The new end date must be in the future.",
        status: 400,
        shouldBeCaptured: false,
      });
    }

    if (newEndDate.getTime() === booking.to.getTime()) {
      throw new ShelfError({
        cause: null,
        label,
        message: "The booking already ends at that date.",
        status: 400,
        shouldBeCaptured: false,
      });
    }

    const activeAssets = getAssetsStillOutForExtend(
      booking.bookingAssets.map((ba) => ba.asset),
      booking.partialCheckins.flatMap((checkin) => checkin.assetIds)
    );

    const kitMembershipIdsStillOut = getKitMembershipIdsStillOut(
      booking.bookingAssets
    );

    const quantityAssetIdsStillOut = new Set(
      getQuantityAssetIdsStillOut({
        assets: booking.bookingAssets.map((ba) => ba.asset),
        slices: booking.bookingAssets,
      })
    );

    if (
      activeAssets.length === 0 &&
      kitMembershipIdsStillOut.length === 0 &&
      quantityAssetIdsStillOut.size === 0
    ) {
      throw new ShelfError({
        cause: null,
        label,
        message:
          "Cannot change the end date. All assets have been returned. Please complete the booking instead.",
        shouldBeCaptured: false,
      });
    }

    const refusalPrefs = prefs ?? resolveFormatPrefs(null, hints);

    const bookingChangedError = () =>
      new ShelfError({
        cause: null,
        label,
        message:
          "The booking changed while you were changing its end date. Reload it and try again.",
        status: 400,
        shouldBeCaptured: false,
      });

    const updatedBooking = await db.$transaction(
      async (tx) => {
        const lockedStatus = await lockBookingForStatusCheck(
          tx,
          booking.id,
          organizationId
        );
        if (lockedStatus !== booking.status) throw bookingChangedError();

        if (movesLater) {
          await applyRequestGrowthRule(tx, {
            bookingId: booking.id,
            organizationId,
            actorUserId: userId,
          });
        }

        if (movesLater) {
          const heldKits = await resolveHeldKits({
            client: tx,
            organizationId,
            membershipIdsStillOut: kitMembershipIdsStillOut,
          });

          const clashingBookings: ClashingBooking[] =
            await findClashingReservations({
              client: tx,
              organizationId,
              bookingId: booking.id,
              activeAssetIds: activeAssets
                .filter((a) => a.type !== AssetType.QUANTITY_TRACKED)
                .map((a) => a.id),
              heldKits,
              after: booking.to,
              until: newEndDate,
              viewer: { userId, seesAllBookings: access.bookings.seeAll },
            });

          if (clashingBookings.length > 0) {
            throw new ShelfError({
              cause: null,
              label,
              message: `Can't extend to ${formatDate(
                newEndDate,
                refusalPrefs
              )}. These bookings reserve items this booking still has out:`,
              additionalData: {
                clashingBookings,
                freeUntil: earliestClashStart(clashingBookings),
              },
              status: 400,
              shouldBeCaptured: false,
            });
          }

          const countedSlices = booking.bookingAssets.filter(
            (ba) =>
              quantityAssetIdsStillOut.has(ba.assetId) &&
              !ba.assetKitId &&
              ba.checkedOutAt &&
              !ba.checkedInAt
          );
          const quantityUnitsOut = new Map<
            string,
            { units: number; title: string; unit: string | null }
          >();
          if (countedSlices.length > 0) {
            const countedAssetIds = [
              ...new Set(countedSlices.map((ba) => ba.assetId)),
            ];
            const returnLogs = await tx.consumptionLog.findMany({
              where: {
                bookingId: booking.id,
                assetId: { in: countedAssetIds },
                category: { in: [...RESERVATION_REDUCING_CATEGORIES] },
              },
              select: { assetId: true, bookingAssetId: true, quantity: true },
            });
            for (const assetId of countedAssetIds) {
              const returnedBySlice = attributeDispositionsByBookingAsset({
                bookingAssetRows: booking.bookingAssets
                  .filter((ba) => ba.assetId === assetId)
                  .map((ba) => ({
                    id: ba.id,
                    quantity: resolveSentUnits(ba),
                    assetKitId: ba.assetKitId,
                  })),
                consumptionLogs: returnLogs.filter(
                  (log) => log.assetId === assetId
                ),
              });
              for (const ba of countedSlices) {
                if (ba.assetId !== assetId) continue;
                const units = Math.max(
                  0,
                  ba.quantity - (returnedBySlice.get(ba.id) ?? 0)
                );
                if (units === 0) continue;
                const entry = quantityUnitsOut.get(assetId) ?? {
                  units: 0,
                  title: ba.asset.title,
                  unit: ba.asset.unitOfMeasure,
                };
                entry.units += units;
                quantityUnitsOut.set(assetId, entry);
              }
            }
          }
          if (quantityUnitsOut.size > 0) {
            await lockEveryAssetForQuantityUpdate(
              tx,
              [...quantityUnitsOut.keys()],
              organizationId
            );
            const availabilityByAsset = await getAssetAvailabilityBatch(
              [...quantityUnitsOut.keys()],
              {
                organizationId,
                window: {
                  from: new Date(Math.max(booking.to.getTime(), Date.now())),
                  to: newEndDate,
                },
                excludeBookingId: booking.id,
                db: tx,
              }
            );
            const short = [...quantityUnitsOut.entries()].flatMap(
              ([assetId, { units, title, unit }]) => {
                const availability = availabilityByAsset.get(assetId);
                const free = Math.max(0, availability?.bookable ?? 0);
                const total = availability?.total ?? 0;
                return units > free
                  ? [{ assetId, title, units, free, total, unit }]
                  : [];
              }
            );
            if (short.length > 0) {
              const day = formatDate(newEndDate, refusalPrefs);
              throw new ShelfError({
                cause: null,
                label,
                message: `Can't extend to ${day}. Not enough units are free until then: ${short
                  .map(
                    (s) =>
                      `"${s.title}" has ${s.units} ${
                        s.unit || (s.units === 1 ? "unit" : "units")
                      } out on this booking, but only ${s.free} of ${
                        s.total
                      } are free`
                  )
                  .join("; ")}.`,
                additionalData: { quantityShortfalls: short },
                status: 400,
                shouldBeCaptured: false,
              });
            }
          }

          await assertModelUnitsNotReservedElsewhere({
            assets: booking.bookingAssets
              .filter((ba) => ba.asset.type === AssetType.INDIVIDUAL)
              .map((ba) => ba.asset),
            bookingId: booking.id,
            bookingStatus: booking.status,
            windowChanged: true,
            organizationId,
            from: booking.to,
            to: newEndDate,
            tx,
            hints,
            userId,
            revealOtherBookings: access.bookings.seeAll,
          });
        }

        return tx.booking
          .update({
            where: {
              id: booking.id,
              organizationId,
              status: booking.status,
              to: booking.to,
            },
            data: {
              status: BookingStatus.ONGOING,
              to: newEndDate,
            },
            include: BOOKING_INCLUDE_FOR_EMAIL,
          })
          .catch((cause) => {
            if (isNotFoundError(cause)) throw bookingChangedError();
            throw cause;
          });
      },
      { timeout: RESERVATION_BATCH_TX_TIMEOUT_MS }
    );

    let jobsRescheduled = true;
    try {
      const live = await bookingDb.findUnique({
        where: { id: booking.id, organizationId },
        select: { to: true, activeSchedulerReference: true },
      });
      if (!live || live.to.getTime() === newEndDate.getTime()) {
        const storedReference =
          live?.activeSchedulerReference ?? booking.activeSchedulerReference;
        await cancelScheduler({
          id: booking.id,
          activeSchedulerReference: storedReference,
        });
        const expected = {
          to: newEndDate,
          activeSchedulerReference: storedReference,
        };

        const { hours } = calcTimeDifference(newEndDate, new Date());

        if (hours < 1) {
          await scheduleNextBookingJob({
            data: {
              id: updatedBooking.id,
              hints,
              eventType: BOOKING_SCHEDULER_EVENTS_ENUM.overdueHandler,
            },
            when: newEndDate,
            expected,
          });

          await sendCheckinReminder(
            updatedBooking,
            updatedBooking._count.bookingAssets,
            hints,
            updatedBooking.organizationId,
            { push: false }
          );
        } else {
          const when = new Date(newEndDate);
          when.setHours(when.getHours() - 1);

          await scheduleNextBookingJob({
            data: {
              id: updatedBooking.id,
              hints,
              eventType: BOOKING_SCHEDULER_EVENTS_ENUM.checkinReminder,
            },
            when,
            expected,
          });
        }
      }
    } catch (cause) {
      jobsRescheduled = false;
      Logger.error(
        new ShelfError({
          cause,
          message:
            "Failed to reschedule the booking jobs after an end-date change.",
          additionalData: { bookingId: booking.id, newEndDate },
          label,
        })
      );
    }

    const user = await getUserByID(userId, {
      select: {
        id: true,
        firstName: true,
        lastName: true,
        displayName: true,
      } satisfies Prisma.UserSelect,
    });
    await createSystemBookingNote({
      bookingId: updatedBooking.id,
      organizationId,
      content: `${wrapUserLinkForNote(user)} ${
        copy.verb
      } the booking from **${wrapDateForNote(
        booking.to
      )}** to **${wrapDateForNote(newEndDate)}**.`,
    });

    try {
      await recordEvent({
        organizationId,
        actorUserId: userId,
        action: "BOOKING_DATES_CHANGED",
        entityType: "BOOKING",
        entityId: updatedBooking.id,
        bookingId: updatedBooking.id,
        field: "to",
        fromValue: booking.to ? booking.to.toISOString() : null,
        toValue: newEndDate.toISOString(),
      });

      if (booking.status === BookingStatus.OVERDUE) {
        await recordEvent({
          organizationId,
          actorUserId: userId,
          action: "BOOKING_STATUS_CHANGED",
          entityType: "BOOKING",
          entityId: updatedBooking.id,
          bookingId: updatedBooking.id,
          field: "status",
          fromValue: BookingStatus.OVERDUE,
          toValue: BookingStatus.ONGOING,
        });
      }
    } catch (err) {
      Logger.error(
        new ShelfError({
          cause: err,
          message: "Failed to record extendBooking activity events",
          additionalData: { bookingId: updatedBooking.id },
          label,
        })
      );
    }

    const recipients = await getBookingNotificationRecipients({
      booking: updatedBooking,
      eventType: copy.eventType,
      organizationId: updatedBooking.organizationId,
      editorUserId: userId,
    });

    if (recipients.length > 0) {
      const custodian = updatedBooking?.custodianUser
        ? resolveUserDisplayName(updatedBooking.custodianUser)
        : updatedBooking.custodianTeamMember?.name ?? "";

      const actor = await resolveBookingEmailActor({
        userId,
        label: copy.actorLabel,
      });

      await sendBookingEmailToAllRecipients({
        eventType: copy.eventType,
        recipients,
        booking: updatedBooking,
        buildText: (textArgs) =>
          extendBookingEmailContent({
            ...textArgs,
            verb: copy.verb,
            bookingName: updatedBooking.name,
            assetsCount: updatedBooking._count.bookingAssets,
            custodian,
            from: updatedBooking.from!,
            to: updatedBooking.to!,
            bookingId: updatedBooking.id,
            oldToDate: booking.to,
            customEmailFooter: updatedBooking.organization.customEmailFooter,
          }),
        buildHeading: (prefs) =>
          `Booking ${copy.verb} from ${formatDate(booking.to, prefs, {
            includeTime: true,
          })} to ${formatDate(newEndDate, prefs, { includeTime: true })}`,
        hints,
        actor,
        actorUserId: userId,
      });
    }

    return { ...updatedBooking, jobsRescheduled };
  } catch (cause) {
    const isShelfError = isLikeShelfError(cause);
    throw new ShelfError({
      cause,
      label,
      title: "Error",
      message: isShelfError
        ? cause.message
        : "Something went wrong while changing the booking end date.",
      additionalData: isShelfError ? cause.additionalData : undefined,
      shouldBeCaptured: isShelfError ? cause.shouldBeCaptured : true,
    });
  }
}

export async function resolveCustodianScope({
  userId,
  organizationId,
}: {
  userId: User["id"];
  organizationId: Organization["id"];
}): Promise<{ userId: string; teamMemberIds: string[] }> {
  const teamMembers = await db.teamMember.findMany({
    where: { userId, organizationId },
    select: { id: true },
  });

  return { userId, teamMemberIds: teamMembers.map((tm) => tm.id) };
}

export async function getBookingsFilterData({
  request,
  userId,
  canSeeAllBookings,
  organizationId,
}: {
  request: Request;
  userId: string;
  canSeeAllBookings: boolean;
  organizationId: Organization["id"];
}) {
  const {
    filters,
    redirectNeeded,
    serializedCookie: filtersCookie,
  } = await getFiltersFromRequest(request, organizationId, {
    name: "bookingFilter_v2",
    path: "/",
  });

  const searchParams = getCurrentSearchParams(request);
  const { page, perPageParam, search, teamMemberIds } =
    getParamsValues(searchParams);

  const cookie = await updateCookieWithPerPage(request, perPageParam);
  const { perPage } = cookie;

  const orderBy = searchParams.get("orderBy") ?? "from";
  const orderDirection = (searchParams.get("orderDirection") ??
    "asc") as SortingDirection;

  let selfServiceData = null;

  if (!canSeeAllBookings) {
    const custodianScope = await resolveCustodianScope({
      userId,
      organizationId,
    });

    if (!custodianScope.teamMemberIds.length) {
      throw new ShelfError({
        cause: null,
        title: "Team member not found",
        message:
          "You are not part of a team in this organization. Please contact your organization admin to resolve this",
        label: "Booking",
        shouldBeCaptured: false,
      });
    }

    selfServiceData = { custodianScope };
  }

  return {
    searchParams,
    cookie,
    page,
    perPage,
    search,
    teamMemberIds,
    orderBy,
    orderDirection,
    selfServiceData,
    filtersCookie,
    filters,
    redirectNeeded,
  };
}

export function custodianScopeClause(scope: {
  userId: string;
  teamMemberIds?: string[];
}): Prisma.BookingWhereInput {
  const selfBranches: Prisma.BookingWhereInput[] = [
    { custodianUserId: scope.userId },
  ];

  if (scope.teamMemberIds?.length) {
    selfBranches.push({
      custodianTeamMemberId: { in: scope.teamMemberIds },
    });
  }

  return selfBranches.length === 1 ? selfBranches[0] : { OR: selfBranches };
}

export async function getMinimalBookings(params: {
  organizationId: Organization["id"];
  userId: Booking["creatorId"];
  statuses?: Booking["status"][] | null;
  restrictToCustodian?: boolean;
  canSeeAllDrafts?: boolean;
}) {
  const {
    organizationId,
    userId,
    statuses,
    restrictToCustodian,
    canSeeAllDrafts,
  } = params;

  try {
    const andClauses: Prisma.BookingWhereInput[] = [
      bookingDraftVisibilityClause(userId, canSeeAllDrafts),
    ];

    if (restrictToCustodian && userId) {
      andClauses.push(
        custodianScopeClause(
          await resolveCustodianScope({ userId, organizationId })
        )
      );
    }

    const where: Prisma.BookingWhereInput = {
      organizationId,
      AND: andClauses,
    };

    if (statuses?.length) {
      where.status = { in: statuses };
    } else {
      where.status = {
        notIn: [BookingStatus.ARCHIVED, BookingStatus.CANCELLED],
      };
    }

    const bookings = await bookingDb.findMany({
      where,
      select: {
        id: true,
        name: true,
        status: true,
        from: true,
        to: true,
      },
      orderBy: [{ from: "asc" }, { id: "asc" }],
    });

    return { bookings };
  } catch (cause) {
    throw new ShelfError({
      cause,
      message:
        "Something went wrong while fetching the bookings. Please try again or contact support.",
      additionalData: { ...params },
      label,
    });
  }
}

export type BookingsWhereParams = {
  organizationId: Organization["id"];
  search?: string | null;
  statuses?: Booking["status"][] | null;
  expiredOnly?: boolean;
  pendingApprovalOnly?: boolean;
  assetIds?: Asset["id"][] | null;
  custodianScope?: {
    userId: string;
    teamMemberIds?: string[];
  } | null;
  custodianTeamMemberIds?: string[] | null;
  writableBy?: { userId: string; access: RoleAccess } | null;
  excludeBookingIds?: Booking["id"][] | null;
  bookingFrom?: Booking["from"] | null;
  bookingTo?: Booking["to"] | null;
  userId: Booking["creatorId"];
  canSeeAllDrafts?: boolean;
  kitId?: string;
  tags?: Tag["id"][];
};

export function buildBookingsWhere(
  params: BookingsWhereParams
): Prisma.BookingWhereInput {
  const {
    organizationId,
    userId,
    canSeeAllDrafts,
    search,
    statuses,
    expiredOnly,
    pendingApprovalOnly,
    custodianScope,
    custodianTeamMemberIds,
    writableBy,
    assetIds,
    excludeBookingIds,
    bookingFrom,
    bookingTo,
    kitId,
    tags,
  } = params;

  const where: Prisma.BookingWhereInput = { organizationId };

  const andClauses: Prisma.BookingWhereInput[] = [
    bookingDraftVisibilityClause(userId, canSeeAllDrafts),
  ];

  if (search?.trim()?.length) {
    const searchTerms = search
      .toLowerCase()
      .trim()
      .split(",")
      .map((term) => term.trim())
      .filter(Boolean);

    where.OR = searchTerms.map((term) => ({
      OR: [
        { name: { contains: term, mode: "insensitive" } },
        { description: { contains: term, mode: "insensitive" } },
        { tags: { some: { name: { contains: term, mode: "insensitive" } } } },
        {
          custodianTeamMember: {
            name: { contains: term, mode: "insensitive" },
          },
        },
        {
          custodianUser: {
            OR: [
              { firstName: { contains: term, mode: "insensitive" } },
              { lastName: { contains: term, mode: "insensitive" } },
              { displayName: { contains: term, mode: "insensitive" } },
            ],
          },
        },
        {
          bookingAssets: {
            some: {
              asset: {
                organizationId,
                OR: [
                  { title: { contains: term, mode: "insensitive" } },
                  {
                    qrCodes: {
                      some: { id: { contains: term, mode: "insensitive" } },
                    },
                  },
                  {
                    barcodes: {
                      some: {
                        value: { contains: term, mode: "insensitive" },
                      },
                    },
                  },
                ],
              },
            },
          },
        },
      ],
    }));
  }

  if (custodianScope) {
    andClauses.push(custodianScopeClause(custodianScope));
  }

  if (writableBy) {
    const writeScope = bookingWriteScopeClause(writableBy);

    if (writeScope) {
      andClauses.push(writeScope);
    }

    const addableStatus = bookingAddableStatusClause({
      access: writableBy.access,
    });

    if (addableStatus) {
      andClauses.push(addableStatus);
    }
  }

  if (custodianTeamMemberIds?.length) {
    andClauses.push({
      custodianTeamMemberId: { in: custodianTeamMemberIds },
    });
  }

  where.AND = andClauses;

  if (statuses?.length) {
    where.status = {
      in: statuses,
    };
  } else {
    where.status = {
      notIn: [BookingStatus.ARCHIVED, BookingStatus.CANCELLED],
    };
  }

  if (expiredOnly) {
    where.status = BookingStatus.RESERVED;
    where.to = { lt: new Date() };
  }

  if (pendingApprovalOnly) {
    where.status = BookingStatus.RESERVED;
    where.approvedAt = null;
    where.organization = {
      bookingSettings: BOOKING_APPROVAL_ENABLED_WHERE,
    };
  }

  if (assetIds?.length) {
    where.bookingAssets = {
      some: {
        assetId: {
          in: assetIds,
        },
      },
    };
  }

  if (excludeBookingIds?.length) {
    where.id = { notIn: excludeBookingIds };
  }

  if (bookingFrom && bookingTo) {
    if (!where.AND) {
      where.AND = [];
    }
    where.AND.push({
      OR: [
        {
          from: { lte: bookingTo },
          to: { gte: bookingFrom },
        },
        {
          from: { gte: bookingFrom },
          to: { lte: bookingTo },
        },
      ],
    });
  }

  if (kitId) {
    where.bookingAssets = {
      some: { asset: { assetKits: { some: { kitId } } } },
    };
  }

  if (tags?.length) {
    if (tags.includes("untagged")) {
      where.tags = { none: {} };
    } else {
      where.tags = { some: { id: { in: tags } } };
    }
  }

  return where;
}

const BOOKINGS_TAB_DEFAULT_STATUSES: BookingStatus[] = [
  BookingStatus.DRAFT,
  BookingStatus.COMPLETE,
  BookingStatus.ONGOING,
  BookingStatus.OVERDUE,
  BookingStatus.RESERVED,
];

export function getBookingsListWhereParams({
  list,
  searchParams,
  organizationId,
  userId,
  custodianScope,
}: {
  list: BookingsList;
  searchParams: URLSearchParams;
  organizationId: Organization["id"];
  userId: User["id"];
  custodianScope: BookingsWhereParams["custodianScope"];
}): BookingsWhereParams {
  const { search, status, teamMemberIds, tags } = getParamsValues(searchParams);

  const {
    statuses: pickedStatuses,
    expiredOnly,
    pendingApprovalOnly,
  } = bookingStatusFilterWhereParams(status);

  const filters = {
    organizationId,
    userId,
    search,
    custodianScope,
    custodianTeamMemberIds: teamMemberIds,
    tags,
    expiredOnly,
    pendingApprovalOnly,
  };

  switch (list.kind) {
    case "index":
      return { ...filters, statuses: pickedStatuses ?? null };
    case "kit":
      return {
        ...filters,
        statuses: pickedStatuses ?? BOOKINGS_TAB_DEFAULT_STATUSES,
        kitId: list.kitId,
      };
    case "asset":
      return {
        ...filters,
        statuses: pickedStatuses ?? BOOKINGS_TAB_DEFAULT_STATUSES,
        assetIds: [list.assetId],
      };
  }
}

export async function getBookings(
  params: BookingsWhereParams & {
    page: number;
    perPage?: number;
    extraInclude?: Prisma.BookingInclude;
    takeAll?: boolean;
    orderBy?: string;
    orderDirection?: SortingDirection;
    skipCount?: boolean;
    includeAssets?: boolean;
    takeCap?: number;
  }
) {
  const {
    page = 1,
    perPage = 8,
    extraInclude,
    takeAll = false,
    orderBy = "from",
    orderDirection = "asc",
    skipCount = false,
    includeAssets = true,
    takeCap,
  } = params;

  try {
    const skip = page > 1 ? (page - 1) * perPage : 0;
    const take = perPage >= 1 && perPage <= 100 ? perPage : 20;

    const where = buildBookingsWhere(params);

    const [bookings, bookingCount] = await Promise.all([
      bookingDb.findMany({
        ...(!takeAll && {
          skip,
          take: takeCap ?? take,
        }),
        where,
        include: {
          ...BOOKING_COMMON_INCLUDE,
          ...((includeAssets
            ? BOOKINGS_LIST_ASSETS_INCLUDE
            : {}) as typeof BOOKINGS_LIST_ASSETS_INCLUDE),
          creator: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              displayName: true,
              profilePicture: true,
            },
          },
          ...(extraInclude || undefined),
        },
        orderBy: [
          { [orderBy]: orderDirection },
          ...(orderBy !== "id" ? [{ id: "asc" as const }] : []),
        ],
      }),
      skipCount ? Promise.resolve(0) : bookingDb.count({ where }),
    ]);

    return { bookings, bookingCount };
  } catch (cause) {
    throw new ShelfError({
      cause,
      message:
        "Something went wrong while fetching the bookings. Please try again or contact support.",
      additionalData: { ...params },
      label,
    });
  }
}

export async function removeAssets({
  booking,
  firstName,
  lastName,
  displayName,
  userId,
  kitIds = [],
  kits = [],
  assets = [],
  standaloneAssetIds,
  organizationId,
}: {
  booking: Pick<Booking, "id"> & {
    assetIds: Asset["id"][];
  };
  firstName: string;
  lastName: string;
  displayName: string | null;
  userId: string;
  kitIds?: Kit["id"][];
  kits?: Array<{ id: string; name: string }>;
  assets?: Array<{ id: string; title: string }>;
  standaloneAssetIds?: Asset["id"][];
  organizationId: Booking["organizationId"];
}) {
  try {
    const { assetIds, id } = booking;

    const removedQtyByAssetId = new Map<string, number>();
    const removedAssetMeta = new Map<
      string,
      {
        id: string;
        title: string;
        type: AssetType;
        unitOfMeasure: string | null;
      }
    >();

    let sourceBookingStatus: BookingStatus | null = null;
    let sourceBookingName = "";

    await db.$transaction(async (tx) => {
      await touchBookingVersion(tx, { bookingId: id, organizationId });

      const sourceBooking = await tx.booking.findUniqueOrThrow({
        where: { id, organizationId },
        select: { status: true, name: true },
      });
      sourceBookingStatus = sourceBooking.status;
      sourceBookingName = sourceBooking.name;

      if (!canUserRemoveBookingAssets(sourceBooking)) {
        throw new ShelfError({
          cause: null,
          message:
            "Removing items is not allowed for the current status of the booking.",
          additionalData: { bookingId: id, status: sourceBooking.status },
          label,
          status: 403,
          shouldBeCaptured: false,
        });
      }

      const removedAssets = await tx.asset.findMany({
        where: { id: { in: assetIds }, organizationId },
        select: {
          id: true,
          assetModelId: true,
          title: true,
          type: true,
          unitOfMeasure: true,
        },
      });
      for (const a of removedAssets) {
        removedAssetMeta.set(a.id, {
          id: a.id,
          title: a.title,
          type: a.type,
          unitOfMeasure: a.unitOfMeasure,
        });
      }

      let rowsToDeleteWhere: Prisma.BookingAssetWhereInput;
      if (kitIds.length > 0) {
        const kitDrivenAssetKits = await tx.assetKit.findMany({
          where: { kitId: { in: kitIds }, assetId: { in: assetIds } },
          select: { id: true, assetId: true },
        });

        const kitMemberAssetIds = new Set(
          kitDrivenAssetKits.map((ak: { assetId: string }) => ak.assetId)
        );
        const resolvedStandaloneAssetIds =
          standaloneAssetIds ??
          assetIds.filter((assetId) => !kitMemberAssetIds.has(assetId));

        const orClauses: Prisma.BookingAssetWhereInput[] = [
          {
            assetKitId: {
              in: kitDrivenAssetKits.map((ak: { id: string }) => ak.id),
            },
          },
        ];
        if (resolvedStandaloneAssetIds.length > 0) {
          orClauses.push({
            assetId: { in: resolvedStandaloneAssetIds },
            assetKitId: null,
          });
        }

        rowsToDeleteWhere =
          orClauses.length === 1
            ? { bookingId: id, ...orClauses[0] }
            : { bookingId: id, OR: orClauses };
      } else if (standaloneAssetIds) {
        const standaloneSet = new Set(standaloneAssetIds);
        const wholeAssetIds = assetIds.filter(
          (assetId) => !standaloneSet.has(assetId)
        );

        const orClauses: Prisma.BookingAssetWhereInput[] = [];
        if (standaloneAssetIds.length > 0) {
          orClauses.push({
            assetId: { in: standaloneAssetIds },
            assetKitId: null,
          });
        }
        if (wholeAssetIds.length > 0) {
          orClauses.push({ assetId: { in: wholeAssetIds } });
        }

        rowsToDeleteWhere =
          orClauses.length === 0
            ? { bookingId: id, assetId: { in: assetIds } }
            : orClauses.length === 1
            ? { bookingId: id, ...orClauses[0] }
            : { bookingId: id, OR: orClauses };
      } else {
        rowsToDeleteWhere = { bookingId: id, assetId: { in: assetIds } };
      }

      const rowsBeingDeleted = await tx.bookingAsset.findMany({
        where: rowsToDeleteWhere,
        select: { assetId: true, quantity: true, bookingModelRequestId: true },
      });
      for (const row of rowsBeingDeleted) {
        removedQtyByAssetId.set(
          row.assetId,
          (removedQtyByAssetId.get(row.assetId) ?? 0) + row.quantity
        );
      }

      await tx.bookingAsset.deleteMany({ where: rowsToDeleteWhere });

      if (sourceBooking.status === BookingStatus.RESERVED) {
        const remainingSlices = await tx.bookingAsset.count({
          where: { bookingId: id },
        });

        if (remainingSlices === 0) {
          const remainingModelRequests = await tx.bookingModelRequest.count({
            where: { bookingId: id },
          });

          if (remainingModelRequests === 0) {
            throw new ShelfError({
              cause: null,
              label,
              title: "Booking would be left empty",
              message: BOOKING_EMPTY_RESERVED_MESSAGE,
              status: 400,
              shouldBeCaptured: false,
              additionalData: { bookingId: id, organizationId },
            });
          }
        }
      }

      const modelRequestReopenEvents: ActivityEventInput[] = [];

      const removalsByRequest = new Map<string, number>();
      for (const row of rowsBeingDeleted) {
        if (!row.bookingModelRequestId) continue;
        removalsByRequest.set(
          row.bookingModelRequestId,
          (removalsByRequest.get(row.bookingModelRequestId) ?? 0) + 1
        );
      }

      for (const [requestId, decrementBy] of removalsByRequest) {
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
        if (!request || request.bookingId !== id) continue;
        if (request.fulfilledQuantity === 0) continue;

        const nextFulfilled = Math.max(
          0,
          request.fulfilledQuantity - decrementBy
        );
        const nextFulfilledAt =
          nextFulfilled < request.quantity ? null : undefined;

        await tx.bookingModelRequest.update({
          where: { id: requestId },
          data: {
            fulfilledQuantity: nextFulfilled,
            ...(nextFulfilledAt === null ? { fulfilledAt: null } : {}),
          },
        });

        if (request.fulfilledAt != null && nextFulfilledAt === null) {
          modelRequestReopenEvents.push({
            organizationId,
            actorUserId: userId,
            action: "BOOKING_MODEL_REQUEST_CHANGED",
            entityType: "BOOKING",
            entityId: id,
            bookingId: id,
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

      await recordEvents(modelRequestReopenEvents, tx);

      if (
        sourceBookingStatus === BookingStatus.ONGOING ||
        sourceBookingStatus === BookingStatus.OVERDUE
      ) {
        await reconcileAssetStatusForBookingExit({
          tx,
          assetIds,
          excludeBookingIds: [],
          organizationId,
        });
      }
    });

    if (sourceBookingStatus === null) {
      throw new ShelfError({
        cause: null,
        message:
          "Internal error: source booking status was not captured during asset removal.",
        additionalData: { bookingId: id, organizationId },
        label,
      });
    }
    const b = {
      id,
      name: sourceBookingName,
      status: sourceBookingStatus,
    };
    if (
      b.status === BookingStatus.ONGOING ||
      b.status === BookingStatus.OVERDUE
    ) {
      await releaseCheckedOutKits(db, {
        kitIds,
        organizationId,
        excludeBookingIds: [id],
      });
    }

    const userForNotes = { firstName, lastName, displayName, id: userId };

    const bookingLink = wrapLinkForNote(`/bookings/${b.id}`, b.name);

    const actuallyRemovedAssetIds = assetIds.filter((assetId) =>
      removedQtyByAssetId.has(assetId)
    );

    const removalNoteData = actuallyRemovedAssetIds.map((assetId) => {
      const assetForNote = removedAssetMeta.get(assetId);
      const removedQty = removedQtyByAssetId.get(assetId);
      if (assetForNote?.title && assetForNote.type) {
        const assetMarkup = wrapAssetWithCountForNote(assetForNote, removedQty);
        return {
          content: `${wrapUserLinkForNote(
            userForNotes
          )} removed ${assetMarkup} from ${bookingLink}.`,
          assetId,
        };
      }
      return {
        content: `${wrapUserLinkForNote(
          userForNotes
        )} removed assets from ${bookingLink}.`,
        assetId,
      };
    });
    for (const note of removalNoteData) {
      await createNotes({
        content: note.content,
        type: "UPDATE",
        userId,
        assetIds: [note.assetId],
        organizationId,
      });
    }

    if (actuallyRemovedAssetIds.length > 0) {
      try {
        await recordEvents(
          actuallyRemovedAssetIds.map((assetId) => {
            const asset = removedAssetMeta.get(assetId);
            const removedQty = removedQtyByAssetId.get(assetId);
            return {
              organizationId,
              actorUserId: userId,
              action: "BOOKING_ASSETS_REMOVED" as const,
              entityType: "BOOKING" as const,
              entityId: booking.id,
              bookingId: booking.id,
              assetId,
              meta: asset ? assetQtyMeta(asset, removedQty) : {},
            };
          })
        );
      } catch (err) {
        Logger.error(
          new ShelfError({
            cause: err,
            message: "Failed to record BOOKING_ASSETS_REMOVED events",
            additionalData: { bookingId: booking.id, assetIds },
            label,
          })
        );
      }
    }

    const hasKits = kitIds && kitIds.length > 0;
    const hasAssets = assets && assets.length > 0;

    if (hasKits && hasAssets) {
      const kitContent =
        kits.length > 0
          ? wrapKitsWithDataForNote(kits, "removed")
          : wrapKitsForNote(kitIds, "removed");

      const assetContent = wrapAssetsWithDataForNote(assets, "removed");

      await createSystemBookingNote({
        bookingId: booking.id,
        organizationId,
        content: `${wrapUserLinkForNote(
          userForNotes
        )} removed ${kitContent} and ${assetContent} from booking.`,
      });
    } else if (hasKits) {
      const kitContent =
        kits.length > 0
          ? wrapKitsWithDataForNote(kits, "removed")
          : wrapKitsForNote(kitIds, "removed");

      await createSystemBookingNote({
        bookingId: booking.id,
        organizationId,
        content: `${wrapUserLinkForNote(
          userForNotes
        )} removed ${kitContent} from booking.`,
      });
    } else if (hasAssets) {
      const assetContent = wrapAssetsWithDataForNote(assets, "removed");

      await createSystemBookingNote({
        bookingId: booking.id,
        organizationId,
        content: `${wrapUserLinkForNote(
          userForNotes
        )} removed ${assetContent} from booking.`,
      });
    }

    return b;
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: isLikeShelfError(cause)
        ? cause.message
        : "Something went wrong while removing assets from the booking. Please try again or contact support.",
      additionalData: { booking, userId },
      label,
    });
  }
}

export async function assertBookingDeleteConfirmed({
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
      bookingDb
        .findFirst({ where: { id, organizationId }, select: { name: true } })
        .then((booking) => booking?.name ?? null),
    label,
  });
}

export async function deleteBooking(
  booking: Pick<Booking, "id" | "organizationId">,
  hints: ClientHint,
  userId?: string
) {
  const { id, organizationId } = booking;
  const currentBooking = await bookingDb.findUnique({
    where: { id, organizationId },
    include: {
      bookingAssets: {
        include: {
          asset: {
            select: {
              id: true,
              type: true,
              assetKits: { select: { kitId: true } },
            },
          },
        },
      },
    },
  });

  if (!currentBooking) {
    throw new ShelfError({
      cause: null,
      message:
        "The booking you are trying to delete does not exist or has already been deleted.",
      label,
      status: 404,
      shouldBeCaptured: false,
    });
  }

  try {
    const activeBooking =
      currentBooking &&
      (currentBooking.status === BookingStatus.OVERDUE ||
        currentBooking.status === BookingStatus.ONGOING)
        ? currentBooking
        : null;

    const uniqueKitIds = new Set(
      activeBooking
        ? await getKitIdsToAcquire({
            slices: activeBooking.bookingAssets,
            organizationId,
          })
        : []
    );
    const hasKits = uniqueKitIds.size > 0;

    const activeAssetIds =
      activeBooking?.bookingAssets.map((ba) => ba.asset.id) ?? [];

    const b = await db.$transaction(async (tx) => {
      const baseTx = tx as unknown as Prisma.TransactionClient;
      const deleted = await baseTx.booking.delete({
        where: { id, organizationId },
        include: {
          ...BOOKING_COMMON_INCLUDE,
          ...BOOKING_INCLUDE_FOR_EMAIL,
          bookingAssets: {
            include: {
              asset: { select: { id: true } },
            },
          },
        },
      });
      if (activeBooking) {
        await reconcileAssetStatusForBookingExit({
          tx,
          assetIds: activeAssetIds,
          excludeBookingIds: [activeBooking.id],
          organizationId,
        });
      }

      return deleted;
    });

    const recipients = await getBookingNotificationRecipients({
      booking: b,
      eventType: "DELETE",
      organizationId,
      editorUserId: userId,
    });

    if (recipients.length > 0) {
      const custodian = b.custodianUser
        ? resolveUserDisplayName(b.custodianUser)
        : b.custodianTeamMember?.name ?? "";

      const actor = await resolveBookingEmailActor({
        userId,
        label: "Deleted by",
      });

      await sendBookingEmailToAllRecipients({
        eventType: "DELETE",
        recipients,
        booking: b,
        buildText: (textArgs) =>
          deletedBookingEmailContent({
            ...textArgs,
            bookingName: b.name,
            assetsCount: b._count.bookingAssets,
            custodian,
            from: b.from as Date,
            to: b.to as Date,
            bookingId: b.id,
            customEmailFooter: b.organization.customEmailFooter,
          }),
        buildHeading: () => `Your booking has been deleted: "${b.name}"`,
        hints,
        actor,
        actorUserId: userId,
        templateProps: {
          hideViewButton: true,
        },
      });
    }

    if (activeBooking && hasKits) {
      await updateBookingKitStates({
        kitIds: [...uniqueKitIds],
        status: KitStatus.AVAILABLE,
        organizationId,
        excludeBookingIds: [b.id],
      });
    }

    await cancelScheduler(
      currentBooking ?? {
        id: b.id,
        activeSchedulerReference: b.activeSchedulerReference,
      }
    );

    return b;
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: isLikeShelfError(cause)
        ? cause.message
        : "Something went wrong while deleting the booking. Please try again or contact support.",
      additionalData: { booking, hints },
      label,
    });
  }
}

function bookingOrgScopeWhere({
  id,
  organizationId,
  userOrganizations,
}: {
  id: Booking["id"];
  organizationId: Booking["organizationId"];
  userOrganizations?: Pick<UserOrganization, "organizationId">[];
}): Prisma.BookingWhereInput {
  return {
    OR: [
      { id, organizationId },
      ...(userOrganizations?.length
        ? [
            {
              id,
              organizationId: {
                in: userOrganizations.map((org) => org.organizationId),
              },
            },
          ]
        : []),
    ],
  };
}

function assertBookingInActiveOrg({
  bookingFound,
  organizationId,
  userOrganizations,
  request,
}: {
  bookingFound: Pick<Booking, "organizationId">;
  organizationId: Booking["organizationId"];
  userOrganizations?: Pick<UserOrganization, "organizationId">[];
  request?: Request;
}): void {
  if (
    userOrganizations?.length &&
    bookingFound.organizationId !== organizationId &&
    userOrganizations.some(
      (org) => org.organizationId === bookingFound.organizationId
    )
  ) {
    const redirectTo =
      typeof request !== "undefined"
        ? getRedirectUrlFromRequest(request)
        : undefined;

    throw new ShelfError({
      cause: null,
      title: "Booking not found",
      message: "",
      additionalData: {
        model: "booking",
        organization: userOrganizations.find(
          (org) => org.organizationId === bookingFound.organizationId
        ),
        redirectTo,
      },
      label,
      status: 404,
      shouldBeCaptured: false,
    });
  }
}

export async function getBooking<T extends Prisma.BookingInclude | undefined>(
  booking: Pick<Booking, "id" | "organizationId"> & {
    userOrganizations?: Pick<UserOrganization, "organizationId">[];
    request: Request;
    extraInclude?: T;
  }
) {
  try {
    const { id, organizationId, userOrganizations, request, extraInclude } =
      booking;

    const mergedInclude = {
      ...BOOKING_WITH_ASSETS_INCLUDE,
      ...extraInclude,
    } as MergeInclude<typeof BOOKING_WITH_ASSETS_INCLUDE, T>;

    const bookingFound = (await bookingDb.findFirstOrThrow({
      where: bookingOrgScopeWhere({ id, organizationId, userOrganizations }),
      include: mergedInclude,
    })) as BookingWithExtraInclude<T>;

    assertBookingInActiveOrg({
      bookingFound,
      organizationId,
      userOrganizations,
      request,
    });

    return bookingFound;
  } catch (cause) {
    const isShelfError = isLikeShelfError(cause);

    throw new ShelfError({
      cause,
      title: "Booking not found",
      message:
        "The booking you are trying to access does not exist or you do not have permission to access it.",
      additionalData: {
        ...booking,
        ...(isShelfError ? cause.additionalData : {}),
      },
      label,
      shouldBeCaptured: isShelfError
        ? cause.shouldBeCaptured
        : !isNotFoundError(cause),
    });
  }
}

export async function getBookingHeaderData({
  id,
  organizationId,
  userOrganizations,
  request,
}: {
  id: Booking["id"];
  organizationId: Booking["organizationId"];
  userOrganizations?: Pick<UserOrganization, "organizationId">[];
  request?: Request;
}) {
  try {
    const bookingFound = await bookingDb.findFirstOrThrow({
      where: bookingOrgScopeWhere({ id, organizationId, userOrganizations }),
      select: {
        id: true,
        name: true,
        status: true,
        from: true,
        to: true,
        custodianUserId: true,
        organizationId: true,
        approvedAt: true,
      },
    });

    assertBookingInActiveOrg({
      bookingFound,
      organizationId,
      userOrganizations,
      request,
    });

    return bookingFound;
  } catch (cause) {
    const isShelfError = isLikeShelfError(cause);

    throw new ShelfError({
      cause,
      title: "Booking not found",
      message:
        "The booking you are trying to access does not exist or you do not have permission to access it.",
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

export async function getBookingsForCalendar(params: {
  request: Request;
  organizationId: Organization["id"];
  userId: string;
  canSeeAllBookings: boolean;
  canSeeAllCustody: boolean;
  canSeeAllDrafts?: boolean;
}) {
  const {
    request,
    organizationId,
    userId,
    canSeeAllBookings,
    canSeeAllCustody,
    canSeeAllDrafts,
  } = params;

  const { searchParams, selfServiceData } = await getBookingsFilterData({
    request,
    canSeeAllBookings,
    organizationId,
    userId,
  });

  const start = searchParams.get("start") as string;
  const end = searchParams.get("end") as string;

  let startDate: Date;
  let endDate: Date;

  if (start && end) {
    startDate = new Date(start);
    endDate = new Date(end);
  } else {
    const now = new Date();
    startDate = new Date(now.getFullYear(), now.getMonth(), 1);
    endDate = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  }

  try {
    const [{ bookings }, calendarApprovalSettings] = await Promise.all([
      getBookings({
        ...getBookingsListWhereParams({
          list: { kind: "index" },
          searchParams,
          organizationId,
          userId,
          custodianScope: selfServiceData?.custodianScope ?? null,
        }),
        canSeeAllDrafts,
        page: 1,
        bookingFrom: startDate,
        bookingTo: endDate,
        includeAssets: false,
        skipCount: true,
        extraInclude: {
          custodianTeamMember: { select: { id: true, name: true } },
          custodianUser: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              displayName: true,
              profilePicture: true,
            },
          },
          creator: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              displayName: true,
              profilePicture: true,
            },
          },
          tags: TAG_WITH_COLOR_SELECT,
        },
        takeAll: true,
      }),
      db.bookingSettings.findUnique({
        where: { organizationId },
        select: BOOKING_APPROVAL_SWITCHES_SELECT,
      }),
    ]);

    const requireBookingApproval = isBookingApprovalEnabled(
      calendarApprovalSettings
    );

    const events = bookings
      .filter((booking) => booking.from && booking.to)
      .map((booking) => {
        const custodianName = booking?.custodianUser
          ? resolveUserDisplayName(booking.custodianUser)
          : booking.custodianTeamMember?.name;

        let title = booking.name;
        if (canSeeAllCustody) {
          title += ` | ${custodianName}`;
        }
        const isPendingApproval = isBookingPendingApproval({
          status: booking.status,
          approvedAt: booking.approvedAt,
          requireBookingApproval,
        });
        return {
          title,
          start: (booking.from as Date).toISOString(),
          end: (booking.to as Date).toISOString(),
          classNames: [
            `bookingId-${booking.id}`,
            ...getStatusClasses(
              booking.status,
              isOneDayEvent(booking.from as Date, booking.to as Date),
              undefined,
              { pendingApproval: isPendingApproval }
            ),
          ],
          extendedProps: {
            url: `/bookings/${booking.id}`,
            status: booking.status,
            isPendingApproval,
            id: booking.id,
            name: booking.name,
            description: booking.description,
            start: (booking.from as Date).toISOString(),
            end: (booking.to as Date).toISOString(),
            custodian: buildCalendarCustodian({
              booking,
              custodianName,
              viewerUserId: userId,
              canSeeAllCustody,
            }),
            creator: {
              id: null,
              name: booking.creator
                ? resolveUserDisplayName(booking.creator)
                : "Unknown",
              user: booking.creator
                ? {
                    id: booking.creator.id,
                    firstName: booking.creator.firstName,
                    lastName: booking.creator.lastName,
                    displayName: booking.creator.displayName,
                    profilePicture: booking.creator.profilePicture,
                  }
                : null,
            },
            tags: booking.tags,
          },
        };
      });

    return events;
  } catch (cause) {
    throw new ShelfError({
      cause,
      message:
        "Something went wrong while fetching the bookings for the calendar. Please try again or contact support.",
      additionalData: { ...params },
      label,
    });
  }
}

export type ICalFeedBooking = Prisma.BookingGetPayload<{
  include: {
    custodianUser: true;
    custodianTeamMember: true;
    bookingAssets: { select: { asset: { select: { title: true } } } };
  };
}>;

export async function getBookingsForICalFeed(params: {
  organizationId: Organization["id"];
  userId: string;
  canSeeAllBookings: boolean;
}): Promise<ICalFeedBooking[]> {
  const { organizationId, userId, canSeeAllBookings } = params;

  const now = new Date();
  const bookingFrom = new Date(now);
  bookingFrom.setMonth(bookingFrom.getMonth() - 1);
  const bookingTo = new Date(now);
  bookingTo.setFullYear(bookingTo.getFullYear() + 1);

  let custodianScope: {
    userId: string;
    teamMemberIds: string[];
  } | null = null;
  if (!canSeeAllBookings) {
    custodianScope = await resolveCustodianScope({ userId, organizationId });
    if (!custodianScope.teamMemberIds.length) {
      throw new ShelfError({
        cause: null,
        title: "Team member not found",
        message:
          "You are not part of a team in this organization. Please contact your organization admin to resolve this.",
        label,
        shouldBeCaptured: false,
      });
    }
  }

  try {
    const { bookings } = await getBookings({
      organizationId,
      userId,
      page: 1,
      takeAll: true,
      skipCount: true,
      custodianScope,
      statuses: [
        BookingStatus.RESERVED,
        BookingStatus.ONGOING,
        BookingStatus.OVERDUE,
        BookingStatus.COMPLETE,
      ],
      bookingFrom,
      bookingTo,
      extraInclude: {
        custodianUser: true,
        custodianTeamMember: true,
        bookingAssets: { select: { asset: { select: { title: true } } } },
      },
    });

    return bookings as unknown as ICalFeedBooking[];
  } catch (cause) {
    throw new ShelfError({
      cause,
      message:
        "Something went wrong while fetching the bookings for the calendar feed.",
      additionalData: { organizationId, userId },
      label,
    });
  }
}

type AssetWithKitId = Pick<Asset, "id"> & {
  assetKits: { kitId: string }[];
};

export function getKitIdsByAssets(assets: AssetWithKitId[]) {
  const allKitIds = assets
    .flatMap((a) => a.assetKits ?? [])
    .map((membership) => membership?.kitId)
    .filter((id): id is string => Boolean(id));

  const uniqueKitIds = new Set(allKitIds);

  return [...uniqueKitIds];
}

type BookingSliceKitProvenance = {
  assetId: string;
  assetKitId: string | null;
  sourceKitId: string | null;
};

async function resolveKitIdByAssetKitId({
  slices,
  organizationId,
  client,
}: {
  slices: Array<{ assetKitId: string | null; sourceKitId: string | null }>;
  organizationId: Organization["id"];
  client: Pick<ExtendedPrismaClient, "assetKit">;
}): Promise<Map<string, string>> {
  const legacyAssetKitIds = slices
    .filter((s) => !s.sourceKitId && Boolean(s.assetKitId))
    .map((s) => s.assetKitId as string);

  if (legacyAssetKitIds.length === 0) return new Map();

  const rows = await client.assetKit.findMany({
    where: { id: { in: legacyAssetKitIds }, organizationId },
    select: { id: true, kitId: true },
  });
  return new Map(rows.map((r) => [r.id, r.kitId]));
}

type AcquireSliceKitAttribution = {
  id: string;
  assetKitId: string | null;
  sourceKitId: string | null;
  asset: {
    type: AssetType;
    assetKits: { kitId: string }[];
  };
};

export async function getKitIdsToAcquireBySlice({
  slices,
  organizationId,
  client = db,
}: {
  slices: AcquireSliceKitAttribution[];
  organizationId: Organization["id"];
  client?: Pick<ExtendedPrismaClient, "assetKit">;
}): Promise<Map<string, Set<string>>> {
  const kitIdByAssetKitId = await resolveKitIdByAssetKitId({
    slices,
    organizationId,
    client,
  });

  const kitIdsBySliceId = new Map<string, Set<string>>();
  for (const slice of slices) {
    const kitIds = new Set<string>();

    if (slice.sourceKitId || slice.assetKitId) {
      const kitId =
        slice.sourceKitId ??
        (slice.assetKitId
          ? kitIdByAssetKitId.get(slice.assetKitId)
          : undefined);
      if (kitId) kitIds.add(kitId);
    } else if (slice.asset?.type === AssetType.INDIVIDUAL) {
      for (const membership of slice.asset.assetKits ?? []) {
        if (membership?.kitId) kitIds.add(membership.kitId);
      }
    }

    if (kitIds.size > 0) kitIdsBySliceId.set(slice.id, kitIds);
  }

  return kitIdsBySliceId;
}

export async function getKitIdsToAcquire(args: {
  slices: AcquireSliceKitAttribution[];
  organizationId: Organization["id"];
  client?: Pick<ExtendedPrismaClient, "assetKit">;
}): Promise<string[]> {
  const kitIdsBySliceId = await getKitIdsToAcquireBySlice(args);
  const kitIds = new Set<string>();
  for (const sliceKitIds of kitIdsBySliceId.values()) {
    for (const kitId of sliceKitIds) kitIds.add(kitId);
  }
  return [...kitIds];
}

export async function getKitIdsByBookingSlices({
  slices,
  organizationId,
  client = db,
}: {
  slices: BookingSliceKitProvenance[];
  organizationId: Organization["id"];
  client?: Pick<typeof db, "assetKit">;
}): Promise<Map<string, Set<string>>> {
  const kitIdByAssetKitId = await resolveKitIdByAssetKitId({
    slices,
    organizationId,
    client,
  });

  const assetIdsByKitId = new Map<string, Set<string>>();
  for (const slice of slices) {
    const kitId =
      slice.sourceKitId ??
      (slice.assetKitId ? kitIdByAssetKitId.get(slice.assetKitId) : undefined);
    if (!kitId) continue;
    const bucket = assetIdsByKitId.get(kitId) ?? new Set<string>();
    bucket.add(slice.assetId);
    assetIdsByKitId.set(kitId, bucket);
  }

  return assetIdsByKitId;
}

type BookingSliceKitAttribution = {
  id: string;
  assetKitId: string | null;
  sourceKitId: string | null;
  assetKits: { kitId: string }[];
  assetType: AssetType;
};

export async function getKitIdsBySlice({
  slices,
  organizationId,
  client = db,
}: {
  slices: BookingSliceKitAttribution[];
  organizationId: Organization["id"];
  client?: Pick<ExtendedPrismaClient, "assetKit">;
}): Promise<Map<string, Set<string>>> {
  const kitIdByAssetKitId = await resolveKitIdByAssetKitId({
    slices,
    organizationId,
    client,
  });

  const kitIdsBySliceId = new Map<string, Set<string>>();
  for (const slice of slices) {
    const kitIds = resolveSliceKitIds(
      { ...slice, assetKits: slice.assetKits ?? [] },
      kitIdByAssetKitId
    );
    if (kitIds.size > 0) kitIdsBySliceId.set(slice.id, kitIds);
  }

  return kitIdsBySliceId;
}

export async function getBookingFlags(
  booking: Pick<Booking, "id" | "from" | "to"> & {
    assetIds: Asset["id"][];
    modelRequestCount?: number;
    organizationId: string;
  }
) {
  const assets = await assetDb.findMany({
    where: {
      id: { in: booking.assetIds },
      organizationId: booking.organizationId,
    },
    select: {
      id: true,
      type: true,
      status: true,
      availableToBook: true,
      archivedAt: true,
      assetKits: { select: { kitId: true } },
      bookingAssets: {
        where: {
          booking: {
            ...(booking.from && booking.to
              ? {
                  id: { not: booking.id },
                  OR: [
                    {
                      status: "RESERVED",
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
              : { id: { not: booking.id } }),
          },
        },
        select: {
          booking: {
            select: { id: true, status: true },
          },
        },
      },
    },
  });

  const hasAssets = assets.length > 0;

  const hasUnavailableAssets = assets.some((asset) => !asset.availableToBook);

  const hasArchivedAssets = assets.some((asset) => asset.archivedAt !== null);

  const hasCheckedOutAssets = assets.some(
    (asset) =>
      asset.type !== AssetType.QUANTITY_TRACKED &&
      asset.status === AssetStatus.CHECKED_OUT
  );

  const hasAlreadyBookedAssets = assets.some((asset) => {
    if (asset.type === AssetType.QUANTITY_TRACKED) return false;
    if (!asset.bookingAssets || asset.bookingAssets.length === 0) return false;

    return asset.bookingAssets.some((ba) => {
      const conflictingBooking = ba.booking;
      if (conflictingBooking.status === "RESERVED") return true;

      if (
        conflictingBooking.status === "ONGOING" ||
        conflictingBooking.status === "OVERDUE"
      ) {
        return asset.status === AssetStatus.CHECKED_OUT;
      }

      return false;
    });
  });

  const hasAssetsInCustody = assets.some(
    (asset) =>
      !isQuantityTracked(asset) && asset.status === AssetStatus.IN_CUSTODY
  );

  const hasKits = assets.some((asset) => (asset.assetKits ?? []).length > 0);
  const hasModelRequests = (booking.modelRequestCount ?? 0) > 0;

  let hasKitsInCustody = false;
  if (hasAssets) {
    const slices = await db.bookingAsset.findMany({
      where: {
        bookingId: booking.id,
        booking: { organizationId: booking.organizationId },
      },
      select: {
        id: true,
        assetKitId: true,
        sourceKitId: true,
        asset: {
          select: { type: true, assetKits: { select: { kitId: true } } },
        },
      },
    });
    const kitIds = await getKitIdsToAcquire({
      slices,
      organizationId: booking.organizationId,
    });
    hasKitsInCustody =
      kitIds.length > 0 &&
      (await db.kit.count({
        where: {
          id: { in: kitIds },
          organizationId: booking.organizationId,
          custody: { isNot: null },
        },
      })) > 0;
  }

  return {
    hasAssets,
    hasUnavailableAssets,
    hasArchivedAssets,
    hasCheckedOutAssets,
    hasAlreadyBookedAssets,
    hasAssetsInCustody,
    hasKitsInCustody,
    hasKits,
    hasModelRequests,
  };
}

export async function getBulkBookingsWhereInput({
  bookingIds,
  organizationId,
  currentSearchParams,
  list,
  access,
  userId,
}: {
  bookingIds: Booking["id"][];
  organizationId: Organization["id"];
  currentSearchParams?: string | null;
  list?: BookingsList | null;
  access: RoleAccess;
  userId?: User["id"];
}): Promise<Prisma.BookingWhereInput> {
  const ownership = getBookingOwnershipScope({ access, userId });
  const selectAll = bookingIds.includes(ALL_SELECTED_KEY);

  if (selectAll && !list) {
    throw new ShelfError({
      cause: null,
      title: "Nothing was changed",
      message:
        "This page is out of date. Reload it and select the bookings again. Nothing was changed.",
      additionalData: { organizationId },
      label,
      status: 400,
      shouldBeCaptured: false,
    });
  }

  const base: Prisma.BookingWhereInput =
    selectAll && list
      ? await getBookingsListWhere({
          list,
          currentSearchParams,
          organizationId,
          access,
          userId,
        })
      : { id: { in: bookingIds }, organizationId };

  if (!ownership) {
    return base;
  }

  return { AND: [base, ownership] };
}

async function getBookingsListWhere({
  list,
  currentSearchParams,
  organizationId,
  access,
  userId,
}: {
  list: BookingsList;
  currentSearchParams?: string | null;
  organizationId: Organization["id"];
  access: RoleAccess;
  userId?: User["id"];
}): Promise<Prisma.BookingWhereInput> {
  if (!userId) {
    throw new ShelfError({
      cause: null,
      message:
        "Cannot resolve which bookings this list shows. Please contact support.",
      additionalData: { organizationId },
      label,
    });
  }

  return buildBookingsWhere(
    {
      ...getBookingsListWhereParams({
        list,
        searchParams: new URLSearchParams(currentSearchParams ?? ""),
        organizationId,
        userId,
        custodianScope: access.bookings.seeAll
          ? null
          : await resolveCustodianScope({ userId, organizationId }),
      }),
      canSeeAllDrafts: access.bookings.writeAll,
    }
  );
}

export async function assertSelectAllWithinOwnership({
  bookingIds,
  matchedCount,
  organizationId,
  currentSearchParams,
  list,
  access,
  userId,
  action,
}: {
  bookingIds: Booking["id"][];
  matchedCount: number;
  organizationId: Organization["id"];
  currentSearchParams?: string | null;
  list?: BookingsList | null;
  access: RoleAccess;
  userId?: User["id"];
  action: string;
}): Promise<void> {
  if (
    access.bookings.writeAll ||
    !list ||
    !bookingIds.includes(ALL_SELECTED_KEY)
  ) {
    return;
  }

  const listCount = await bookingDb.count({
    where: await getBookingsListWhere({
      list,
      currentSearchParams,
      organizationId,
      access,
      userId,
    }),
  });

  if (listCount === matchedCount) {
    return;
  }

  throw new ShelfError({
    cause: null,
    title: "Nothing was changed",
    message: `You can only ${action} bookings you created or hold, and this list also shows other bookings. Select your bookings one by one instead. Nothing was changed.`,
    additionalData: { organizationId, listCount, matchedCount },
    label,
    status: 403,
    shouldBeCaptured: false,
  });
}

export async function bulkDeleteBookings({
  bookingIds,
  organizationId,
  userId,
  hints,
  currentSearchParams,
  list,
  access,
  confirmation,
}: {
  bookingIds: Booking["id"][];
  organizationId: Organization["id"];
  userId: User["id"];
  hints: ClientHint;
  currentSearchParams?: string | null;
  list?: BookingsList | null;
  access: RoleAccess;
  confirmation: string | null | undefined;
}) {
  try {
    const where = await getBulkBookingsWhereInput({
      bookingIds,
      organizationId,
      currentSearchParams,
      list,
      access,
      userId,
    });

    const [bookings, user] = await Promise.all([
      bookingDb.findMany({
        where,
        include: {
          ...BOOKING_INCLUDE_FOR_EMAIL,
          bookingAssets: {
            include: {
              asset: {
                select: {
                  id: true,
                  type: true,
                  assetKits: { select: { kitId: true } },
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

    assertBulkSelectionWithinOwnership({
      bookingIds,
      foundIds: bookings.map((booking) => booking.id),
      access,
      action: "delete",
    });
    await assertSelectAllWithinOwnership({
      bookingIds,
      matchedCount: bookings.length,
      organizationId,
      currentSearchParams,
      list,
      access,
      userId,
      action: "delete",
    });

    assertBulkDeleteConfirmed({
      selectedIds: bookingIds,
      confirmation,
      matchedCount: bookings.length,
      noun: { one: "booking", many: "bookings" },
      label,
    });

    const overdueOrOngoingBookings = bookings.filter(
      (booking) => booking.status === "OVERDUE" || booking.status === "ONGOING"
    );

    const bookingsWithSchedulerReference = bookings.filter(
      (booking) => !!booking.activeSchedulerReference
    );

    await db.$transaction(async (tx) => {
      await tx.booking.deleteMany({
        where: {
          id: { in: bookings.map((booking) => booking.id) },
          organizationId,
        },
      });

      if (overdueOrOngoingBookings.length > 0) {
        const allAssets = overdueOrOngoingBookings.flatMap((booking) =>
          booking.bookingAssets.map((ba) => ba.asset)
        );

        const uniqueKitIds = new Set(
          await getKitIdsToAcquire({
            slices: overdueOrOngoingBookings.flatMap((b) => b.bookingAssets),
            organizationId,
          })
        );

        await reconcileAssetStatusForBookingExit({
          tx,
          assetIds: allAssets.map((asset) => asset.id),
          excludeBookingIds: bookings.map((booking) => booking.id),
          organizationId,
        });

        await releaseCheckedOutKits(tx, {
          kitIds: [...uniqueKitIds],
          organizationId,
          excludeBookingIds: bookings.map((booking) => booking.id),
        });
      }

      const notesData = bookings
        .map((booking) =>
          booking.bookingAssets.map((ba) => ({
            userId,
            assetId: ba.asset.id,
            content: `${wrapNameForNote(
              resolveUserDisplayName(user)
            )} deleted booking ${wrapNameForNote(booking.name)}.`,
            type: "UPDATE" as const,
          }))
        )
        .flat() satisfies Prisma.NoteCreateManyInput[];

      await tx.note.createMany({ data: notesData });
    });

    await Promise.all(
      bookingsWithSchedulerReference.map((booking) => cancelScheduler(booking))
    );

    const actor =
      bookings.length > 0
        ? await resolveBookingEmailActor({ userId, label: "Deleted by" })
        : undefined;

    for (const b of bookings) {
      const recipients = await getBookingNotificationRecipients({
        booking: b,
        eventType: "DELETE",
        organizationId,
        editorUserId: userId,
      });

      if (recipients.length > 0) {
        const custodian =
          resolveUserDisplayName(b.custodianUser) ||
          b.custodianTeamMember?.name ||
          "";

        await sendBookingEmailToAllRecipients({
          eventType: "DELETE",
          recipients,
          booking: b,
          buildText: (textArgs) =>
            deletedBookingEmailContent({
              ...textArgs,
              bookingName: b.name,
              assetsCount: b.bookingAssets.length,
              custodian,
              from: b.from as Date,
              to: b.to as Date,
              bookingId: b.id,
            }),
          buildHeading: () => `Your booking has been deleted: "${b.name}"`,
          hints,
          actor,
          actorUserId: userId,
          templateProps: {
            hideViewButton: true,
          },
        });
      }
    }
  } catch (cause) {
    rethrowIfClientError(cause);

    const message =
      cause instanceof ShelfError
        ? cause.message
        : "Something went wrong while bulk deleting bookings.";

    throw new ShelfError({
      cause,
      message,
      additionalData: { bookingIds, organizationId },
      label,
    });
  }
}

export async function bulkArchiveBookings({
  bookingIds,
  organizationId,
  userId,
  currentSearchParams,
  list,
  access,
}: {
  bookingIds: Booking["id"][];
  organizationId: Organization["id"];
  userId?: User["id"];
  currentSearchParams?: string | null;
  list?: BookingsList | null;
  access: RoleAccess;
}) {
  try {
    const where = await getBulkBookingsWhereInput({
      bookingIds,
      organizationId,
      currentSearchParams,
      list,
      access,
      userId,
    });

    const selectedBookings = await bookingDb.findMany({
      where,
      select: {
        id: true,
        status: true,
        approvedAt: true,
        to: true,
        custodianUserId: true,
        activeSchedulerReference: true,
      },
    });

    assertBulkSelectionWithinOwnership({
      bookingIds,
      foundIds: selectedBookings.map((booking) => booking.id),
      access,
      action: "archive",
    });
    await assertSelectAllWithinOwnership({
      bookingIds,
      matchedCount: selectedBookings.length,
      organizationId,
      currentSearchParams,
      list,
      access,
      userId,
      action: "archive",
    });

    const bookings = selectedBookings.filter(
      (b) => b.status !== BookingStatus.ARCHIVED
    );

    const ineligibleBookings = bookings.filter(
      (b) => !isBookingArchivable({ status: b.status, to: b.to })
    );

    if (ineligibleBookings.length > 0) {
      throw new ShelfError({
        cause: null,
        message:
          "Some selected bookings can't be archived. You can only archive completed bookings, or reserved bookings whose end date has passed.",
        label,
        additionalData: {
          bookings: ineligibleBookings,
          organizationId,
          bookingIds,
        },
        status: 400,
        shouldBeCaptured: false,
      });
    }

    const reservedIds = bookings
      .filter((b) => b.status === BookingStatus.RESERVED)
      .map((b) => b.id);
    const completeIds = bookings
      .filter((b) => b.status === BookingStatus.COMPLETE)
      .map((b) => b.id);

    let archivedCompleteCount = 0;
    if (completeIds.length > 0) {
      const { count } = await bookingDb.updateMany({
        where: {
          id: { in: completeIds },
          organizationId,
          status: BookingStatus.COMPLETE,
        },
        data: { status: BookingStatus.ARCHIVED },
      });
      archivedCompleteCount = count;
    }

    let archivedReservedCount = 0;
    if (reservedIds.length > 0) {
      const { count } = await bookingDb.updateMany({
        where: {
          id: { in: reservedIds },
          organizationId,
          status: BookingStatus.RESERVED,
        },
        data: { status: BookingStatus.ARCHIVED, archivedWithoutCheckin: true },
      });
      archivedReservedCount = count;
    }

    const archivedCount = archivedCompleteCount + archivedReservedCount;
    let archivedBookings = bookings;
    if (archivedCount !== completeIds.length + reservedIds.length) {
      const archivedRows = await bookingDb.findMany({
        where: {
          id: { in: bookings.map((b) => b.id) },
          organizationId,
          status: BookingStatus.ARCHIVED,
        },
        select: { id: true },
      });
      const archivedIds = new Set(archivedRows.map((b) => b.id));
      archivedBookings = bookings.filter((b) => archivedIds.has(b.id));
    }

    await recordEvents(
      archivedBookings.map((booking) => ({
        organizationId,
        actorUserId: userId ?? null,
        action: "BOOKING_ARCHIVED" as const,
        entityType: "BOOKING" as const,
        entityId: booking.id,
        bookingId: booking.id,
      }))
    );

    const pendingIds = await pendingApprovalBookingIds({
      organizationId,
      bookings: archivedBookings,
    });
    for (const booking of archivedBookings) {
      await createStatusTransitionNote({
        bookingId: booking.id,
        organizationId,
        fromStatus: booking.status,
        toStatus: BookingStatus.ARCHIVED,
        userId,
        custodianUserId: booking.custodianUserId || undefined,
        fromPendingApproval: pendingIds.has(booking.id),
      });
    }

    await Promise.all(archivedBookings.map((b) => cancelScheduler(b)));
  } catch (cause) {
    const isShelfError = isLikeShelfError(cause);

    throw new ShelfError({
      cause,
      message: isShelfError
        ? cause.message
        : "Something went wrong while archiving bookings.",
      additionalData: isShelfError
        ? cause.additionalData
        : {
            bookingIds,
            organizationId,
          },
      label,
    });
  }
}

export async function bulkCancelBookings({
  bookingIds,
  organizationId,
  userId,
  hints,
  currentSearchParams,
  list,
  access,
}: {
  bookingIds: Booking["id"][];
  organizationId: Organization["id"];
  userId: User["id"];
  hints: ClientHint;
  currentSearchParams?: string | null;
  list?: BookingsList | null;
  access: RoleAccess;
}) {
  try {
    const where = await getBulkBookingsWhereInput({
      bookingIds,
      organizationId,
      currentSearchParams,
      list,
      access,
      userId,
    });

    const [bookings, user] = await Promise.all([
      bookingDb.findMany({
        where,
        include: {
          ...BOOKING_INCLUDE_FOR_EMAIL,
          bookingAssets: {
            include: {
              asset: {
                select: {
                  id: true,
                  type: true,
                  assetKits: { select: { kitId: true } },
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

    assertBulkSelectionWithinOwnership({
      bookingIds,
      foundIds: bookings.map((booking) => booking.id),
      access,
      action: "cancel",
    });

    const pendingIds = await pendingApprovalBookingIds({
      organizationId,
      bookings,
    });

    await assertSelectAllWithinOwnership({
      bookingIds,
      matchedCount: bookings.length,
      organizationId,
      currentSearchParams,
      list,
      access,
      userId,
      action: "cancel",
    });

    const unavailableBookingStatus: BookingStatus[] = [
      BookingStatus.ARCHIVED,
      BookingStatus.CANCELLED,
      BookingStatus.COMPLETE,
      BookingStatus.DRAFT,
    ];

    const someUnavailableToCancelBookings = bookings.some((b) =>
      unavailableBookingStatus.includes(b.status)
    );

    if (someUnavailableToCancelBookings) {
      throw new ShelfError({
        cause: null,
        message:
          "There are some unavailable to cancel booking selected. Please make sure you are selecting the booking which are allowed to cancel.",
        label,
        additionalData: {
          bookings,
          organizationId,
          bookingIds,
        },
      });
    }

    const ongoingOrOverdueBookings = bookings.filter(
      (b) => b.status === "ONGOING" || b.status === "OVERDUE"
    );

    const bookingsWithSchedulerReference = bookings.filter(
      (booking) => !!booking.activeSchedulerReference
    );

    await db.$transaction(async (tx) => {
      await tx.booking.updateMany({
        where: { id: { in: bookings.map((b) => b.id) }, organizationId },
        data: { status: BookingStatus.CANCELLED },
      });

      if (ongoingOrOverdueBookings.length > 0) {
        const allAssets = ongoingOrOverdueBookings.flatMap((b) =>
          b.bookingAssets.map((ba) => ba.asset)
        );
        const uniqueKitIds = new Set(
          await getKitIdsToAcquire({
            slices: ongoingOrOverdueBookings.flatMap((b) => b.bookingAssets),
            organizationId,
          })
        );

        await reconcileAssetStatusForBookingExit({
          tx,
          assetIds: allAssets.map((a) => a.id),
          excludeBookingIds: bookings.map((b) => b.id),
          organizationId,
        });

        await releaseCheckedOutKits(tx, {
          kitIds: [...uniqueKitIds],
          organizationId,
          excludeBookingIds: bookings.map((b) => b.id),
        });
      }

      const actor = wrapUserLinkForNote({ ...user, id: userId });
      const notesData = bookings
        .map((b) =>
          b.bookingAssets.map((ba) => ({
            assetId: ba.asset.id,
            content: `${actor} cancelled booking.`,
            userId,
            type: "UPDATE" as const,
          }))
        )
        .flat() satisfies Prisma.NoteCreateManyInput[];

      await tx.note.createMany({ data: notesData });

      for (const booking of bookings) {
        await createStatusTransitionNote({
          bookingId: booking.id,
          organizationId,
          fromStatus: booking.status,
          toStatus: BookingStatus.CANCELLED,
          userId,
          custodianUserId: booking.custodianUserId || undefined,
          fromPendingApproval: pendingIds.has(booking.id),
        });
      }

      await recordEvents(
        bookings.map((booking) => ({
          organizationId,
          actorUserId: userId,
          action: "BOOKING_CANCELLED" as const,
          entityType: "BOOKING" as const,
          entityId: booking.id,
          bookingId: booking.id,
        })),
        tx
      );
    });

    await Promise.all(
      bookingsWithSchedulerReference.map((booking) => cancelScheduler(booking))
    );

    const actor =
      bookings.length > 0
        ? await resolveBookingEmailActor({ userId, label: "Cancelled by" })
        : undefined;

    for (const b of bookings) {
      const recipients = await getBookingNotificationRecipients({
        booking: b,
        eventType: "CANCEL",
        organizationId,
        editorUserId: userId,
      });

      if (recipients.length > 0) {
        const custodian =
          resolveUserDisplayName(b.custodianUser) ||
          b.custodianTeamMember?.name ||
          "";

        await sendBookingEmailToAllRecipients({
          eventType: "CANCEL",
          recipients,
          booking: b,
          buildText: (textArgs) =>
            cancelledBookingEmailContent({
              ...textArgs,
              bookingName: b.name,
              assetsCount: b._count.bookingAssets,
              custodian,
              from: b.from as Date,
              to: b.to as Date,
              bookingId: b.id,
              customEmailFooter: b.organization.customEmailFooter,
            }),
          buildHeading: () => `Your booking has been cancelled: "${b.name}"`,
          hints,
          actor,
          actorUserId: userId,
        });
      }
    }
  } catch (cause) {
    const isShelfError = isLikeShelfError(cause);

    throw new ShelfError({
      cause,
      message: isShelfError
        ? cause.message
        : "Something went wrong while bulk cancelling bookings.",
      additionalData: isShelfError
        ? cause.additionalData
        : { bookingIds, organizationId, userId },
      label,
    });
  }
}

async function createNotesForScannedAssetsAndKits({
  booking,
  assetIds,
  kitIds,
  organizationId,
  userId,
}: {
  booking: { id: string; name: string };
  assetIds: string[];
  kitIds: string[];
  organizationId: string;
  userId: string;
}) {
  const [assets, scannedKits, bookedRows] = await Promise.all([
    assetDb.findMany({
      where: { id: { in: assetIds }, organizationId },
      select: {
        id: true,
        title: true,
        type: true,
        unitOfMeasure: true,
      },
    }),
    kitIds.length > 0
      ? db.kit.findMany({
          where: { id: { in: kitIds }, organizationId },
          select: {
            id: true,
            name: true,
            assetKits: { select: { assetId: true } },
          },
        })
      : Promise.resolve([]),
    assetIds.length > 0
      ? db.bookingAsset.findMany({
          where: { bookingId: booking.id, assetId: { in: assetIds } },
          select: { assetId: true, quantity: true },
        })
      : Promise.resolve([] as Array<{ assetId: string; quantity: number }>),
  ]);

  const bookedQtyByAssetId = new Map<string, number>();
  for (const row of bookedRows) {
    bookedQtyByAssetId.set(
      row.assetId,
      (bookedQtyByAssetId.get(row.assetId) ?? 0) + row.quantity
    );
  }
  const assetById = new Map(assets.map((a) => [a.id, a]));

  const arrivedAssetIds = new Set(assetIds);
  const kits = scannedKits.filter((kit) =>
    kit.assetKits.some((ak) => arrivedAssetIds.has(ak.assetId))
  );

  const assetIdToKitName = new Map<string, string>();
  kits.forEach((kit) => {
    kit.assetKits.forEach((ak) => {
      assetIdToKitName.set(ak.assetId, kit.name);
    });
  });

  const standaloneAssetIds = assetIds.filter((id) => !assetIdToKitName.has(id));
  const standaloneAssets = assets.filter((asset) =>
    standaloneAssetIds.includes(asset.id)
  );

  const user = await getUserByID(userId, {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      displayName: true,
    } satisfies Prisma.UserSelect,
  });
  const userForNotes = { ...user, id: userId };

  const hasKits = kits.length > 0;
  const hasAssets = standaloneAssets.length > 0;

  if (hasKits && hasAssets) {
    const kitContent = wrapKitsWithDataForNote(
      kits.map((kit) => ({ id: kit.id, name: kit.name })),
      "added"
    );
    const assetContent = wrapAssetsWithDataForNote(standaloneAssets, "added");

    await createSystemBookingNote({
      bookingId: booking.id,
      organizationId,
      content: `${wrapUserLinkForNote(
        userForNotes
      )} added ${kitContent} and ${assetContent} to booking.`,
    });
  } else if (hasKits) {
    const kitContent = wrapKitsWithDataForNote(
      kits.map((kit) => ({ id: kit.id, name: kit.name })),
      "added"
    );

    await createSystemBookingNote({
      bookingId: booking.id,
      organizationId,
      content: `${wrapUserLinkForNote(
        userForNotes
      )} added ${kitContent} to booking.`,
    });
  } else if (hasAssets) {
    const assetContent = wrapAssetsWithDataForNote(standaloneAssets, "added");

    await createSystemBookingNote({
      bookingId: booking.id,
      organizationId,
      content: `${wrapUserLinkForNote(
        userForNotes
      )} added ${assetContent} to booking.`,
    });
  }

  const bookingLink = wrapLinkForNote(`/bookings/${booking.id}`, booking.name);

  const standaloneAssetIdsSet = new Set(standaloneAssetIds);
  const kitAssetIds = assetIds.filter((id) => !standaloneAssetIdsSet.has(id));

  const assetNotes: Array<{ assetId: string; content: string }> = [];

  if (standaloneAssetIds.length > 0) {
    for (const assetId of standaloneAssetIds) {
      const asset = assetById.get(assetId);
      const qty = bookedQtyByAssetId.get(assetId);
      const content =
        asset?.title && asset?.type
          ? `${wrapUserLinkForNote(
              userForNotes
            )} added ${wrapAssetWithCountForNote(
              asset,
              qty
            )} to ${bookingLink}.`
          : `${wrapUserLinkForNote(
              userForNotes
            )} added asset to ${bookingLink}.`;
      assetNotes.push({ assetId, content });
    }
  }

  if (kitAssetIds.length > 0) {
    const assetsByKit = new Map<string, string[]>();
    kitAssetIds.forEach((assetId) => {
      const kitName = assetIdToKitName.get(assetId);
      if (kitName) {
        if (!assetsByKit.has(kitName)) {
          assetsByKit.set(kitName, []);
        }
        assetsByKit.get(kitName)!.push(assetId);
      }
    });

    for (const [kitName, kitAssetIds] of assetsByKit.entries()) {
      const kit = kits.find((k) => k.name === kitName);
      if (kit) {
        const kitLink = wrapLinkForNote(`/kits/${kit.id}`, kit.name);
        for (const assetId of kitAssetIds) {
          const asset = assetById.get(assetId);
          const qty = bookedQtyByAssetId.get(assetId);
          const content =
            asset?.title && asset?.type
              ? `${wrapUserLinkForNote(
                  userForNotes
                )} added ${wrapAssetWithCountForNote(
                  asset,
                  qty
                )} via ${kitLink} to ${bookingLink}.`
              : `${wrapUserLinkForNote(
                  userForNotes
                )} added asset via ${kitLink} to ${bookingLink}.`;
          assetNotes.push({ assetId, content });
        }
      }
    }
  }

  await createNotesPerAsset({
    notes: assetNotes,
    type: "UPDATE",
    userId,
    organizationId,
  });
}

async function addScannedAssetsToBookingWithinTx(
  tx: any,
  {
    assetIds,
    bookingId,
    organizationId,
    userId,
    quantities = {},
    kitSlices = [],
    callerAccess,
    hints,
    revealOtherBookings = false,
  }: {
    assetIds: Asset["id"][];
    kitIds?: string[];
    bookingId: Booking["id"];
    organizationId: Booking["organizationId"];
    userId: string;
    quantities?: Record<Asset["id"], number>;
    kitSlices?: ScannedKitSliceSpec[];
    callerAccess?: RoleAccess;
    hints?: ClientHint;
    revealOtherBookings?: boolean;
  }
) {
  const allScannedAssetIds = Array.from(
    new Set([...assetIds, ...kitSlices.map((s) => s.assetId)])
  );

  await assertAssetsBelongToOrg(
    { assetIds: allScannedAssetIds, organizationId },
    tx
  );
  await assertAssetKitsBelongToOrg(
    {
      assetKitIds: kitSlices.map((s) => s.assetKitId).filter(Boolean),
      organizationId,
    },
    tx
  );

  const scanTargetStatus = await lockBookingForStatusCheck(
    tx,
    bookingId,
    organizationId
  );
  assertBookingIsOpen({
    status: scanTargetStatus,
    operation: "add scanned items to",
    bookingId,
  });
  if (callerAccess) {
    assertCanAddBookingItems({
      access: callerAccess,
      bookingStatus: scanTargetStatus,
    });
  }

  const bookingWindow: { from: Date | null; to: Date | null } | null =
    await tx.booking.findFirst({
      where: { id: bookingId, organizationId },
      select: { from: true, to: true },
    });

  let archivedKitMembersLeftOut = 0;
  if (allScannedAssetIds.length > 0) {
    await lockAssetsForArchiveGuard(tx, allScannedAssetIds, organizationId);
    await assertAssetsAreNotArchived(
      {
        assetIds,
        organizationId,
        fix: "remove-from-list",
        actorUserId: userId,
      },
      tx
    );

    const kitMemberIds = [...new Set(kitSlices.map((slice) => slice.assetId))];
    const archivedKitMemberCount =
      kitMemberIds.length > 0
        ? await tx.asset.count({
            where: {
              id: { in: kitMemberIds },
              organizationId,
              archivedAt: { not: null },
            },
          })
        : 0;
    const archivedKitMemberIds = new Set<string>(
      archivedKitMemberCount > 0
        ? (
            await tx.asset.findMany({
              where: {
                id: { in: kitMemberIds },
                organizationId,
                archivedAt: { not: null },
              },
              select: { id: true },
            })
          ).map((asset: { id: string }) => asset.id)
        : []
    );

    if (archivedKitMemberIds.size > 0) {
      const kitIdByAssetKitId = new Map<string, string>(
        (
          await tx.assetKit.findMany({
            where: {
              id: {
                in: [
                  ...new Set(
                    kitSlices.map((slice) => slice.assetKitId).filter(Boolean)
                  ),
                ],
              },
            },
            select: { id: true, kitId: true },
          })
        ).map((ak: { id: string; kitId: string }) => [ak.id, ak.kitId])
      );
      const kitIdOf = (slice: ScannedKitSliceSpec) =>
        kitIdByAssetKitId.get(slice.assetKitId);

      const activeKitSlices = kitSlices.filter(
        (slice) => !archivedKitMemberIds.has(slice.assetId)
      );
      const kitIdsStillBooked = new Set(activeKitSlices.map(kitIdOf));
      const emptiedKitIds = [
        ...new Set(
          kitSlices
            .filter((slice) => archivedKitMemberIds.has(slice.assetId))
            .map(kitIdOf)
            .filter(
              (kitId): kitId is string =>
                Boolean(kitId) && !kitIdsStillBooked.has(kitId)
            )
        ),
      ];
      if (emptiedKitIds.length > 0) {
        const emptiedKits: { id: string; name: string }[] =
          await tx.kit.findMany({
            where: { id: { in: emptiedKitIds }, organizationId },
            select: { id: true, name: true },
          });
        throw new ShelfError({
          cause: null,
          title: "Kit has no active assets",
          message: kitsWithoutActiveAssetsRefusal({
            kits: emptiedKits.map((kit) => ({
              name: kit.name,
              hasArchivedAssets: true,
            })),
            action: "booking",
          }),
          additionalData: {
            bookingId,
            kitIdsWithoutActiveAssets: emptiedKits.map((kit) => kit.id),
          },
          label: "Booking",
          status: 400,
          shouldBeCaptured: false,
        });
      }
      archivedKitMembersLeftOut = archivedKitMemberIds.size;
      kitSlices = activeKitSlices;
    }
  }

  if (
    allScannedAssetIds.length > 0 &&
    bookingWindow?.from &&
    bookingWindow.to
  ) {
    const candidates = await tx.asset.findMany({
      where: {
        id: { in: allScannedAssetIds },
        organizationId,
        archivedAt: null,
      },
      select: {
        id: true,
        title: true,
        status: true,
        type: true,
        bookingAssets: {
          ...createBookingConflictConditions({
            currentBookingId: bookingId,
            fromDate: bookingWindow.from,
            toDate: bookingWindow.to,
          }),
          select: {
            booking: { select: { id: true, status: true } },
          },
        },
      },
    });

    type ConflictCandidate = {
      id: string;
      title: string;
      status: string;
      type: string;
      bookingAssets: Array<{ booking: { id: string; status: string } }>;
    };
    const conflicted = (candidates as ConflictCandidate[]).filter((asset) =>
      hasAssetBookingConflicts(asset, bookingId)
    );

    if (conflicted.length > 0) {
      const conflictedNames = conflicted
        .slice(0, 3)
        .map((asset) => asset.title)
        .join(", ");
      const additionalCount = conflicted.length > 3 ? conflicted.length - 3 : 0;
      const additionalText =
        additionalCount > 0 ? ` and ${additionalCount} more` : "";

      throw new ShelfError({
        cause: null,
        label,
        title: "Booking conflict",
        message: `Cannot add to booking. Some assets are already booked or checked out for an overlapping period: ${conflictedNames}${additionalText}. Please remove them and try again.`,
        status: 400,
        shouldBeCaptured: false,
      });
    }

    await assertKitsNotBookedElsewhere(
      {
        slices: kitSlices.map((slice) => ({
          assetId: slice.assetId,
          assetKitId: slice.assetKitId,
          sourceKitId: null,
        })),
        bookingId,
        from: bookingWindow.from,
        to: bookingWindow.to,
        organizationId,
        action: "add to booking",
      },
      tx
    );
  }

  type ScannedAssetMeta = Pick<
    Asset,
    "id" | "title" | "type" | "assetModelId" | "unitOfMeasure"
  >;
  const scannedAssetsMeta: ScannedAssetMeta[] =
    allScannedAssetIds.length > 0
      ? await tx.asset.findMany({
          where: {
            id: { in: allScannedAssetIds },
            organizationId,
            archivedAt: null,
          },
          select: {
            id: true,
            title: true,
            type: true,
            assetModelId: true,
            unitOfMeasure: true,
          },
        })
      : [];
  const scannedAssetsMetaById = new Map<string, ScannedAssetMeta>(
    scannedAssetsMeta.map((a) => [a.id, a])
  );

  const preExistingStandaloneRows: { assetId: string; quantity: number }[] =
    allScannedAssetIds.length > 0
      ? await tx.bookingAsset.findMany({
          where: {
            bookingId,
            assetId: { in: allScannedAssetIds },
            assetKitId: null,
          },
          select: { assetId: true, quantity: true },
        })
      : [];

  const preExistingStandaloneScannedIds = new Set<string>(
    preExistingStandaloneRows.map((row) => row.assetId)
  );

  const effectiveKitSlices = kitSlices.filter(
    (slice) =>
      !(
        preExistingStandaloneScannedIds.has(slice.assetId) &&
        scannedAssetsMetaById.get(slice.assetId)?.type === AssetType.INDIVIDUAL
      )
  );

  const qtScannedAssetIds = [
    ...new Set(
      assetIds.filter(
        (assetId) =>
          scannedAssetsMetaById.get(assetId)?.type ===
          AssetType.QUANTITY_TRACKED
      )
    ),
  ];

  if (qtScannedAssetIds.length > 0) {
    const preExistingQtyByAssetId = new Map<string, number>(
      preExistingStandaloneRows.map((row) => [row.assetId, row.quantity])
    );

    await lockEveryAssetForQuantityUpdate(
      tx,
      qtScannedAssetIds,
      organizationId
    );

    await assertAssetQuantitiesAvailable(
      qtScannedAssetIds.map((assetId) => {
        const meta = scannedAssetsMetaById.get(assetId);
        return {
          assetId,
          requestedQuantity:
            (preExistingQtyByAssetId.get(assetId) ?? 0) +
            (quantities[assetId] ?? 1),
          assetTitle: meta?.title ?? "",
          unitOfMeasure: meta?.unitOfMeasure,
        };
      }),
      {
        organizationId,
        tx,
        window:
          bookingWindow?.from && bookingWindow?.to
            ? { from: bookingWindow.from, to: bookingWindow.to }
            : null,
        excludeBookingId: bookingId,
      }
    );
  }

  const newStandaloneScans = [...new Set(assetIds)]
    .filter((assetId) => !preExistingStandaloneScannedIds.has(assetId))
    .map((assetId) => scannedAssetsMetaById.get(assetId))
    .filter((meta): meta is ScannedAssetMeta => meta !== undefined);

  const scannedAssetKitIds = [
    ...new Set(effectiveKitSlices.map((slice) => slice.assetKitId)),
  ];
  const preExistingScannedAssetKitIds = new Set<string>(
    scannedAssetKitIds.length > 0
      ? (
          await tx.bookingAsset.findMany({
            where: { bookingId, assetKitId: { in: scannedAssetKitIds } },
            select: { assetKitId: true },
          })
        ).map((row: { assetKitId: string | null }) => row.assetKitId)
      : []
  );

  const newKitSlices = effectiveKitSlices.filter(
    (slice) => !preExistingScannedAssetKitIds.has(slice.assetKitId)
  );

  const newKitDrivenScans = newKitSlices
    .map((slice) => scannedAssetsMetaById.get(slice.assetId))
    .filter((meta): meta is ScannedAssetMeta => meta !== undefined)
    .filter((meta) => meta.type === AssetType.INDIVIDUAL);

  const fulfilmentCandidates = [
    ...new Map(
      [...newStandaloneScans, ...newKitDrivenScans].map((meta) => [
        meta.id,
        meta,
      ])
    ).values(),
  ];

  await assertModelUnitsNotReservedElsewhere({
    assets: fulfilmentCandidates.filter(
      (meta) => meta.type === AssetType.INDIVIDUAL
    ),
    bookingId,
    bookingStatus: scanTargetStatus,
    organizationId,
    from: bookingWindow?.from,
    to: bookingWindow?.to,
    tx,
    hints,
    userId,
    revealOtherBookings,
  });

  const modelRequestIdByAssetId = await fulfilModelRequestsForAssets({
    bookingId,
    assets: fulfilmentCandidates,
    organizationId,
    userId,
    tx,
  });

  const preExistingScannedAssetIds = [...new Set(assetIds)].filter((assetId) =>
    preExistingStandaloneScannedIds.has(assetId)
  );

  let claimedAssetIds: string[] = [];
  if (preExistingScannedAssetIds.length > 0) {
    const claimedRequestIdByAssetId = await claimUnstampedBookingRows(
      {
        bookingId,
        assetIds: preExistingScannedAssetIds,
        organizationId,
        userId,
      },
      tx
    );
    claimedAssetIds = Array.from(claimedRequestIdByAssetId.keys());
  }

  const referencedAssetKitIds = Array.from(
    new Set(newKitSlices.map((s) => s.assetKitId).filter(Boolean))
  );
  const assetKitById = new Map<string, { quantity: number; kitId: string }>(
    referencedAssetKitIds.length > 0
      ? (
          await tx.assetKit.findMany({
            where: { id: { in: referencedAssetKitIds } },
            select: { id: true, quantity: true, kitId: true },
          })
        ).map((ak: { id: string; quantity: number; kitId: string }) => [
          ak.id,
          { quantity: ak.quantity, kitId: ak.kitId },
        ])
      : []
  );

  const stampedAssetIds = new Set<string>();

  function takeModelRequestId(assetId: string): string | null {
    if (stampedAssetIds.has(assetId)) return null;
    const requestId = modelRequestIdByAssetId.get(assetId);
    if (!requestId) return null;
    stampedAssetIds.add(assetId);
    return requestId;
  }

  const rowsToCreate = [
    ...newStandaloneScans.map((meta) => ({
      assetId: meta.id,
      quantity: quantities[meta.id] ?? 1,
      assetKitId: null,
      sourceKitId: null,
      bookingModelRequestId: takeModelRequestId(meta.id),
    })),
    ...newKitSlices.map((slice) => ({
      assetId: slice.assetId,
      quantity:
        slice.quantity ?? assetKitById.get(slice.assetKitId)?.quantity ?? 1,
      assetKitId: slice.assetKitId,
      sourceKitId:
        assetKitById.get(slice.assetKitId)?.kitId || slice.kitId || null,
      bookingModelRequestId: takeModelRequestId(slice.assetId),
    })),
  ];

  const booking = await tx.booking.update({
    where: { id: bookingId, organizationId },
    data: { bookingAssets: { create: rowsToCreate } },
    select: {
      id: true,
      name: true,
      status: true,
    },
  });

  const approvalCleared =
    rowsToCreate.some((row) => row.bookingModelRequestId === null) &&
    (await applyRequestGrowthRule(tx, {
      bookingId,
      organizationId,
      actorUserId: userId,
    }));

  const addedAssetIds = Array.from(
    new Set([
      ...newStandaloneScans.map((meta) => meta.id),
      ...newKitSlices.map((slice) => slice.assetId),
    ])
  );

  if (addedAssetIds.length > 0) {
    const addedQtyByAssetId = new Map<string, number>();
    for (const meta of newStandaloneScans) {
      addedQtyByAssetId.set(
        meta.id,
        (addedQtyByAssetId.get(meta.id) ?? 0) + (quantities[meta.id] ?? 1)
      );
    }
    for (const slice of newKitSlices) {
      const sliceQty =
        slice.quantity ?? assetKitById.get(slice.assetKitId)?.quantity ?? 1;
      addedQtyByAssetId.set(
        slice.assetId,
        (addedQtyByAssetId.get(slice.assetId) ?? 0) + sliceQty
      );
    }

    await recordEvents(
      addedAssetIds.map((assetId) => {
        const asset = scannedAssetsMetaById.get(assetId);
        return {
          organizationId,
          actorUserId: userId,
          action: "BOOKING_ASSETS_ADDED" as const,
          entityType: "BOOKING" as const,
          entityId: bookingId,
          bookingId,
          assetId,
          meta: asset
            ? assetQtyMeta(asset, addedQtyByAssetId.get(assetId))
            : {},
        };
      }),
      tx
    );
  }

  return {
    booking,
    addedAssetIds,
    claimedAssetIds,
    archivedKitMembersLeftOut,
    approvalCleared,
  };
}

export async function addScannedAssetsToBooking({
  assetIds,
  kitIds = [],
  bookingId,
  organizationId,
  userId,
  quantities = {},
  kitSlices = [],
  access,
  inSameTransaction,
  hints,
  seesAllBookings,
  atCheckout = false,
}: {
  assetIds: Asset["id"][];
  kitIds?: string[];
  bookingId: Booking["id"];
  organizationId: Booking["organizationId"];
  userId: string;
  hints?: ClientHint;
  seesAllBookings?: boolean;
  inSameTransaction?: (
    tx: Parameters<Parameters<typeof db.$transaction>[0]>[0]
  ) => Promise<void>;
  atCheckout?: boolean;
  access: RoleAccess | null;
  quantities?: Record<Asset["id"], number>;
  kitSlices?: ScannedKitSliceSpec[];
}) {
  try {
    await assertScannedUnitsAreNotKitMembers({
      bookingId,
      organizationId,
      looseAssetIds: assetIds,
      exemptKitIds: [],
    });

    const {
      booking: updatedBooking,
      addedAssetIds,
      claimedAssetIds,
      archivedKitMembersLeftOut,
    } = await assetBatchTx(async (tx) => {
      const result = await addScannedAssetsToBookingWithinTx(tx, {
        assetIds,
        kitIds,
        bookingId,
        organizationId,
        userId,
        quantities,
        kitSlices,
        callerAccess: access ?? undefined,
        hints,
        revealOtherBookings:
          seesAllBookings ?? access?.bookings.seeAll ?? false,
      });
      if (atCheckout) {
        if (result.approvalCleared) {
          throw requestGrowthRefusal({
            bookingId,
            status: result.booking.status,
          });
        }
        await assertRequestApprovedWithinTx(tx, {
          bookingId,
          organizationId,
          actorUserId: userId,
        });
      }
      await inSameTransaction?.(tx);
      return result;
    });

    await createNotesForScannedAssetsAndKits({
      booking: updatedBooking,
      assetIds: addedAssetIds,
      kitIds,
      organizationId,
      userId,
    });

    return {
      booking: updatedBooking,
      addedAssetIds,
      claimedAssetIds,
      archivedKitMembersLeftOut,
    };
  } catch (cause) {
    const message =
      cause instanceof ShelfError
        ? cause.message
        : "Something went wrong while adding scanned assets to booking.";

    throw new ShelfError({
      cause,
      message,
      additionalData: { assetIds, kitIds, bookingId, organizationId, userId },
      label,
    });
  }
}

export async function getExistingBookingDetails(
  bookingId: string,
  organizationId: string
) {
  try {
    const booking = await bookingDb.findFirst({
      where: { id: bookingId, organizationId },
      select: {
        id: true,
        status: true,
        creatorId: true,
        custodianUserId: true,
        bookingAssets: {
          include: {
            asset: { select: { id: true, title: true } },
          },
        },
      },
    });

    if (!booking) {
      throw new ShelfError({
        cause: null,
        message: "Booking not found.",
        status: 404,
        label: "Booking",
        shouldBeCaptured: false,
      });
    }

    const addableStatuses: BookingStatus[] = [
      BookingStatus.DRAFT,
      BookingStatus.RESERVED,
      BookingStatus.ONGOING,
      BookingStatus.OVERDUE,
    ];
    if (!addableStatuses.includes(booking.status!)) {
      throw new ShelfError({
        cause: null,
        message:
          "Items can only be added to Draft, Reserved, Ongoing or Overdue bookings.",
        status: 400,
        label: "Booking",
        shouldBeCaptured: false,
      });
    }

    return booking;
  } catch (cause: ShelfError | any) {
    throw new ShelfError({
      cause,
      message:
        cause?.message ||
        "Something went wrong while getting existing booking details.",
      additionalData: { bookingId },
      label: "Booking",
    });
  }
}

export async function getAvailableAssetsIdsForBooking(
  assetIds: Asset["id"][],
  organizationId: string,
  actorUserId?: string
): Promise<string[]> {
  try {
    await assertAssetsAreNotArchived({ assetIds, organizationId, actorUserId });

    const selectedAssets = await assetDb.findMany({
      where: { id: { in: assetIds }, organizationId, archivedAt: null },
      select: {
        status: true,
        id: true,
        type: true,
        assetKits: { select: { kitId: true } },
      },
    });

    if (selectedAssets.some(isDirectBookingBlockedByKit)) {
      throw new ShelfError({
        cause: null,
        message: "Cannot add assets that belong to a kit.",
        label: "Booking",
        status: 400,
        shouldBeCaptured: false,
      });
    }

    return selectedAssets.map((asset) => asset.id);
  } catch (cause: ShelfError | any) {
    throw new ShelfError({
      cause: cause,
      message: cause?.message
        ? cause.message
        : "Something went wrong while getting available assets.",
      label: "Assets",
    });
  }
}

export async function processBooking(
  bookingId: string,
  assetIds: string[],
  organizationId: string,
  auth: { userId: string; access: RoleAccess }
) {
  try {
    const [finalAssetIds, bookingInfo] = await Promise.all([
      getAvailableAssetsIdsForBooking(assetIds, organizationId, auth.userId),
      getExistingBookingDetails(bookingId, organizationId),
    ]);

    validateBookingOwnership({
      booking: {
        creatorId: bookingInfo.creatorId,
        custodianUserId: bookingInfo.custodianUserId,
      },
      userId: auth.userId,
      access: auth.access,
      action: "add items to",
    });

    assertCanAddBookingItems({
      access: auth.access,
      bookingStatus: bookingInfo.status,
    });

    if (!finalAssetIds.length) {
      throw new ShelfError({
        cause: null,
        message: "No assets available.",
        status: 400,
        label: "Booking",
        shouldBeCaptured: false,
      });
    }

    if (
      bookingInfo.status === BookingStatus.ONGOING ||
      bookingInfo.status === BookingStatus.OVERDUE
    ) {
      const existingAssetIds = new Set(
        bookingInfo.bookingAssets.map((ba) => ba.assetId)
      );
      const newAssetIdsToCheck = finalAssetIds.filter(
        (id) => !existingAssetIds.has(id)
      );

      const checkedOutAssets =
        newAssetIdsToCheck.length > 0
          ? await assetDb.findMany({
              where: buildAddToActiveBookingBlockerWhere({
                assetIds: newAssetIdsToCheck,
                organizationId,
              }),
              select: { id: true, title: true },
            })
          : [];

      if (checkedOutAssets.length > 0) {
        throw new ShelfError({
          cause: null,
          title: "Not allowed. Assets already checked out",
          message: `The following assets are already checked out and cannot be added to the booking: ${checkedOutAssets
            .map((asset) => asset.title)
            .join(", ")}`,
          additionalData: { checkedOutAssets, bookingId },
          status: 400,
          label: "Booking",
          shouldBeCaptured: false,
        });
      }
    }

    return {
      finalAssetIds,
      bookingInfo,
    };
  } catch (cause) {
    let message = "Something went wrong while processing the booking.";
    if (isLikeShelfError(cause)) {
      message = cause.message;
    }

    throw new ShelfError({
      cause: cause,
      message,
      label: "Booking",
    });
  }
}

export async function assertKitsAddableToActiveBooking({
  kitIds,
  existingAssetKitIds,
  bookingStatus,
  bookingId,
  organizationId,
}: {
  kitIds: string[];
  existingAssetKitIds: Set<string>;
  bookingStatus: BookingStatus;
  bookingId: string;
  organizationId: string;
}): Promise<void> {
  if (
    bookingStatus !== BookingStatus.ONGOING &&
    bookingStatus !== BookingStatus.OVERDUE
  ) {
    return;
  }

  const kitIdsAlreadyOnBooking = new Set(
    existingAssetKitIds.size > 0
      ? (
          await db.assetKit.findMany({
            where: {
              id: { in: [...existingAssetKitIds] },
              kitId: { in: kitIds },
              organizationId,
            },
            select: { kitId: true },
          })
        ).map((ak) => ak.kitId)
      : []
  );

  const kitIdsToGuard = kitIds.filter((id) => !kitIdsAlreadyOnBooking.has(id));
  if (kitIdsToGuard.length === 0) {
    return;
  }

  const checkedOutKits = await db.kit.findMany({
    where: {
      id: { in: kitIdsToGuard },
      organizationId,
      status: KitStatus.CHECKED_OUT,
    },
    select: { id: true, name: true },
  });

  if (checkedOutKits.length > 0) {
    throw new ShelfError({
      cause: null,
      title: "Not allowed. Kits already checked out",
      message: `The following kits are already checked out and cannot be added to the booking: ${checkedOutKits
        .map((kit) => kit.name)
        .join(", ")}`,
      additionalData: { checkedOutKits, bookingId },
      status: 400,
      label,
      shouldBeCaptured: false,
    });
  }
}

export async function loadBookingsData({
  request,
  organizationId,
  userId,
  access,
  ids,
}: {
  request: Request;
  organizationId: string;
  userId: string;
  access: RoleAccess;
  ids?: string[];
}): Promise<BookingLoaderResponse> {
  const searchParams = getCurrentSearchParams(request);
  const { page, search } = getParamsValues(searchParams);
  const perPage = 20;

  const custodianScope = !access.bookings.seeAll
    ? await resolveCustodianScope({ userId, organizationId })
    : undefined;

  const { bookings, bookingCount } = await getBookings({
    organizationId,
    page,
    perPage,
    search,
    userId,
    statuses: ADDABLE_BOOKING_STATUSES,
    ...(custodianScope && { custodianScope }),
    canSeeAllDrafts: access.bookings.writeAll,
    writableBy: { userId, access },
  });

  const header: HeaderData = {
    title: "Bookings",
  };

  const modelName = {
    singular: "booking",
    plural: "bookings",
  };

  const totalPages = Math.ceil(bookingCount / perPage);
  const hints = getClientHint(request);

  return {
    showModal: true,
    header,
    bookings,
    search,
    page,
    bookingCount,
    totalPages,
    perPage,
    modelName,
    ids,
    hints,
  };
}

export type BookingKitDriftAsset = {
  assetId: string;
  title: string;
  type: AssetType;
  quantity: number;
};

export type BookingKitDrift = {
  kitId: string;
  kitName: string;
  added: BookingKitDriftAsset[];
  removed: BookingKitDriftAsset[];
};

export async function computeBookingKitDrift({
  bookingId,
  organizationId,
}: {
  bookingId: Booking["id"];
  organizationId: Organization["id"];
}): Promise<BookingKitDrift[]> {
  try {
    const kitSourcedSlices = await db.bookingAsset.findMany({
      where: {
        bookingId,
        booking: { organizationId },
        OR: [{ sourceKitId: { not: null } }, { assetKitId: { not: null } }],
      },
      select: {
        assetId: true,
        quantity: true,
        assetKitId: true,
        sourceKitId: true,
        asset: {
          select: {
            id: true,
            title: true,
            type: true,
          },
        },
      },
    });

    if (kitSourcedSlices.length === 0) return [];

    const legacyAssetKitIds = kitSourcedSlices
      .filter((s) => s.sourceKitId === null)
      .map((s) => s.assetKitId)
      .filter((id): id is string => id !== null);

    let kitIdByAssetKitId = new Map<string, string>();
    if (legacyAssetKitIds.length > 0) {
      const assetKitRows = await db.assetKit.findMany({
        where: { id: { in: legacyAssetKitIds } },
        select: { id: true, kitId: true },
      });
      kitIdByAssetKitId = new Map(assetKitRows.map((ak) => [ak.id, ak.kitId]));
    }

    const sliceByKitId = new Map<string, Map<string, BookingKitDriftAsset>>();
    for (const slice of kitSourcedSlices) {
      const kitId =
        slice.sourceKitId ??
        (slice.assetKitId
          ? kitIdByAssetKitId.get(slice.assetKitId)
          : undefined);
      if (!kitId) continue;
      const bucket =
        sliceByKitId.get(kitId) ?? new Map<string, BookingKitDriftAsset>();
      if (!bucket.has(slice.assetId)) {
        bucket.set(slice.assetId, {
          assetId: slice.assetId,
          title: slice.asset.title,
          type: slice.asset.type,
          quantity: slice.quantity,
        });
      }
      sliceByKitId.set(kitId, bucket);
    }

    const kitIds = [...sliceByKitId.keys()];
    if (kitIds.length === 0) return [];

    await assertKitsBelongToOrg({ kitIds, organizationId });

    const kits = await db.kit.findMany({
      where: { id: { in: kitIds }, organizationId },
      select: {
        id: true,
        name: true,
        assetKits: {
          select: {
            assetId: true,
            quantity: true,
            asset: {
              select: { id: true, title: true, type: true },
            },
          },
        },
      },
    });

    const kitsById = new Map(kits.map((k) => [k.id, k]));

    const drifts: BookingKitDrift[] = [];

    for (const kitId of kitIds) {
      const kit = kitsById.get(kitId);
      if (!kit) continue;

      const snapshotForKit = [...(sliceByKitId.get(kitId)?.values() ?? [])];
      const snapshotAssetIds = new Set(snapshotForKit.map((s) => s.assetId));

      const currentAssetIds = new Set(kit.assetKits.map((ak) => ak.assetId));

      const added: BookingKitDriftAsset[] = kit.assetKits
        .filter((ak) => !snapshotAssetIds.has(ak.assetId))
        .map((ak) => ({
          assetId: ak.assetId,
          title: ak.asset.title,
          type: ak.asset.type,
          quantity: ak.quantity,
        }));

      const removed: BookingKitDriftAsset[] = snapshotForKit.filter(
        (s) => !currentAssetIds.has(s.assetId)
      );

      if (added.length === 0 && removed.length === 0) continue;

      drifts.push({
        kitId,
        kitName: kit.name,
        added,
        removed,
      });
    }

    return drifts;
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: isLikeShelfError(cause)
        ? cause.message
        : "Something went wrong while computing booking kit drift.",
      label,
      additionalData: { bookingId, organizationId },
    });
  }
}

export async function duplicateBooking({
  bookingId,
  organizationId,
  userId,
  from,
  to,
  request,
  access,
}: {
  bookingId: Booking["id"];
  organizationId: Organization["id"];
  userId: User["id"];
  from: Date;
  to: Date;
  request: Request;
  access: RoleAccess;
}) {
  try {
    const bookingToDuplicate = await getBooking({
      id: bookingId,
      organizationId,
      request,
      extraInclude: {
        notificationRecipients: { select: { id: true } },
        modelRequests: {
          select: {
            assetModelId: true,
            quantity: true,
            fulfilledQuantity: true,
            assetModel: { select: { name: true } },
          },
        },
      },
    });

    assertCanDuplicateBooking({ booking: bookingToDuplicate, userId, access });

    const standaloneSourceSlices = bookingToDuplicate.bookingAssets.filter(
      (ba) => ba.assetKitId == null && ba.sourceKitId == null
    );

    const distinctKitIds = new Set<string>();
    for (const slice of bookingToDuplicate.bookingAssets) {
      const kitId =
        slice.sourceKitId ??
        slice.asset.assetKits.find((ak) => ak.id === slice.assetKitId)?.kitId;
      if (kitId) distinctKitIds.add(kitId);
    }

    const kitIdsList = [...distinctKitIds];
    let kitDrivenCreateRows: Array<{
      assetId: string;
      quantity: number;
      assetKitId: string;
      kitId: string;
      asset: { type: AssetType; unitOfMeasure: string | null };
    }> = [];

    if (kitIdsList.length > 0) {
      await assertKitsBelongToOrg({
        kitIds: kitIdsList,
        organizationId,
      });

      const currentKitAssets = await db.assetKit.findMany({
        where: { kitId: { in: kitIdsList } },
        select: {
          id: true,
          assetId: true,
          quantity: true,
          kitId: true,
          asset: {
            select: { type: true, unitOfMeasure: true },
          },
        },
      });

      kitDrivenCreateRows = currentKitAssets.map((ak) => ({
        assetId: ak.assetId,
        quantity: ak.quantity,
        assetKitId: ak.id,
        kitId: ak.kitId,
        asset: ak.asset,
      }));
    }

    const createSlices = [
      ...standaloneSourceSlices.map((ba) => ({
        assetId: ba.assetId,
        quantity: ba.quantity,
        assetKitId: null,
        sourceKitId: null,
      })),
      ...kitDrivenCreateRows.map((row) => ({
        assetId: row.assetId,
        quantity: row.quantity,
        assetKitId: row.assetKitId,
        sourceKitId: row.kitId,
      })),
    ];

    const newBooking = await db.$transaction(async (tx) => {
      const sliceAssetIds = [...new Set(createSlices.map((s) => s.assetId))];
      await lockAssetsForArchiveGuard(tx, sliceAssetIds, organizationId);
      const archivedAssetIds = new Set(
        sliceAssetIds.length > 0
          ? (
              await tx.asset.findMany({
                where: {
                  id: { in: sliceAssetIds },
                  organizationId,
                  archivedAt: { not: null },
                },
                select: { id: true },
              })
            ).map((a) => a.id)
          : []
      );
      const isActive = (row: { assetId: string }) =>
        !archivedAssetIds.has(row.assetId);
      const slicesToCreate = createSlices.filter(isActive);

      const created = await tx.booking.create({
        data: {
          name: bookingToDuplicate.name + " (Copy)",
          description: bookingToDuplicate.description,
          from,
          to,
          organizationId,
          creatorId: userId,
          status: BookingStatus.DRAFT,
          custodianTeamMemberId: bookingToDuplicate.custodianTeamMemberId,
          custodianUserId: bookingToDuplicate.custodianUserId,
          bookingAssets: {
            create: slicesToCreate,
          },
          tags: {
            connect: bookingToDuplicate.tags.map((tag) => ({ id: tag.id })),
          },
          ...(bookingToDuplicate.notificationRecipients?.length
            ? {
                notificationRecipients: {
                  connect: bookingToDuplicate.notificationRecipients.map(
                    (tm: { id: string }) => ({ id: tm.id })
                  ),
                },
              }
            : {}),
        },
      });

      await recordEvent(
        {
          organizationId,
          actorUserId: userId,
          action: "BOOKING_CREATED",
          entityType: "BOOKING",
          entityId: created.id,
          bookingId: created.id,
          meta: {
            assetCount: slicesToCreate.length,
            duplicatedFromBookingId: bookingToDuplicate.id,
          },
        },
        tx
      );

      if (slicesToCreate.length > 0) {
        const eventRows: Array<{
          assetId: string;
          quantity: number;
          asset: { type: AssetType; unitOfMeasure: string | null };
        }> = [
          ...standaloneSourceSlices.map((ba) => ({
            assetId: ba.assetId,
            quantity: ba.quantity,
            asset: ba.asset,
          })),
          ...kitDrivenCreateRows.map((row) => ({
            assetId: row.assetId,
            quantity: row.quantity,
            asset: row.asset,
          })),
        ].filter(isActive);

        await recordEvents(
          eventRows.map((row) => ({
            organizationId,
            actorUserId: userId,
            action: "BOOKING_ASSETS_ADDED" as const,
            entityType: "BOOKING" as const,
            entityId: created.id,
            bookingId: created.id,
            assetId: row.assetId,
            meta: assetQtyMeta(row.asset, row.quantity),
          })),
          tx
        );
      }

      return {
        booking: created,
        droppedArchivedCount: archivedAssetIds.size,
      };
    });

    const openRequests = bookingToDuplicate.modelRequests
      .map((request) => ({
        assetModelId: request.assetModelId,
        assetModelName: request.assetModel.name,
        quantity: request.quantity - request.fulfilledQuantity,
      }))
      .filter((request) => request.quantity > 0);

    let reducedModelReservations: ReducedModelReservation[];
    try {
      reducedModelReservations = await reserveModelsUpToAvailability({
        bookingId: newBooking.booking.id,
        organizationId,
        userId,
        requested: openRequests,
      });
    } catch (cause) {
      Logger.error(
        new ShelfError({
          cause,
          label,
          message:
            "Failed to copy model reservations onto a duplicated booking.",
          additionalData: { bookingId: newBooking.booking.id, organizationId },
        })
      );
      reducedModelReservations = openRequests.map((request) => ({
        assetModelId: request.assetModelId,
        assetModelName: request.assetModelName,
        requested: request.quantity,
        reserved: 0,
        failed: true as const,
      }));
    }

    return {
      ...newBooking.booking,
      droppedArchivedCount: newBooking.droppedArchivedCount,
      reducedModelReservations,
    };
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: isLikeShelfError(cause)
        ? cause.message
        : "Something went wrong while duplicating booking.",
      label,
    });
  }
}

export async function hasPartialCheckins(bookingId: string): Promise<boolean> {
  const count = await db.partialBookingCheckin.count({
    where: { bookingId },
  });
  return count > 0;
}

export function getPartialCheckinHistory(bookingId: string) {
  return db.partialBookingCheckin.findMany({
    where: { bookingId },
    include: {
      checkedInBy: {
        select: {
          firstName: true,
          lastName: true,
          displayName: true,
          email: true,
        },
      },
    },
    orderBy: { checkinTimestamp: "desc" },
  });
}

export async function getTotalPartialCheckinCount(
  bookingId: string
): Promise<number> {
  const result = await db.partialBookingCheckin.aggregate({
    where: { bookingId },
    _sum: { checkinCount: true },
  });
  return result._sum.checkinCount || 0;
}

export async function getPartiallyCheckedInAssetIds(
  bookingId: string
): Promise<string[]> {
  const partialCheckins = await db.partialBookingCheckin.findMany({
    where: { bookingId },
    select: { assetIds: true },
  });

  const allAssetIds = partialCheckins.flatMap((pc) => pc.assetIds);
  return [...new Set(allAssetIds)];
}

export async function getDetailedPartialCheckinData(bookingId: string) {
  const partialCheckins = await db.partialBookingCheckin.findMany({
    where: { bookingId },
    include: {
      checkedInBy: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          displayName: true,
          profilePicture: true,
        },
      },
    },
    orderBy: { checkinTimestamp: "asc" },
  });

  const assetCheckinRecord: Record<
    string,
    {
      checkinDate: Date;
      checkedInBy: {
        id: string;
        firstName: string | null;
        lastName: string | null;
        displayName: string | null;
        profilePicture: string | null;
      };
    }
  > = {};

  const checkedInAssetIds: string[] = [];

  partialCheckins.forEach((checkin) => {
    checkin.assetIds.forEach((assetId) => {
      if (!assetCheckinRecord[assetId]) {
        assetCheckinRecord[assetId] = {
          checkinDate: checkin.checkinTimestamp,
          checkedInBy: checkin.checkedInBy,
        };
        checkedInAssetIds.push(assetId);
      }
    });
  });

  return {
    checkedInAssetIds,
    partialCheckinDetails: assetCheckinRecord,
  };
}

export type PartialCheckinDetailsType = Record<
  string,
  {
    checkinDate: Date | string;
    checkedInBy: {
      id: string;
      firstName: string | null;
      lastName: string | null;
      displayName: string | null;
      profilePicture: string | null;
    };
  }
>;

export async function checkinAssets({
  formData,
  request,
  bookingId,
  organizationId,
  userId,
  authSession,
  provenance,
}: {
  formData: FormData;
  request: Request;
  bookingId: string;
  organizationId: string;
  userId: string;
  authSession: AuthSession;
  provenance: BookingMethodProvenance;
}) {
  const {
    assetIds,
    checkins,
    selectedBookingAssetIds,
    checkinIntentChoice,
    returnJson,
  } = parseData(
    formData,
    partialCheckinAssetsSchema.extend({
      checkinIntentChoice: z.nativeEnum(CheckinIntentEnum).optional(),
      returnJson: z
        .string()
        .optional()
        .transform((val) => val === "true"),
    })
  );

  if (
    (!assetIds || assetIds.length === 0) &&
    (!checkins || checkins.length === 0)
  ) {
    throw new ShelfError({
      cause: null,
      status: 400,
      label,
      message: "No assets provided for check-in.",
      shouldBeCaptured: false,
    });
  }

  const hints = getClientHint(request);

  const result = await partialCheckinBooking({
    id: bookingId,
    organizationId,
    assetIds,
    checkins,
    userId,
    hints,
    intentChoice: checkinIntentChoice,
    provenance: withSelectedBookingAssetIds(
      provenance,
      selectedBookingAssetIds,
      (checkins ?? []).map((checkin) => checkin.bookingAssetId)
    ),
  });

  const touchedCount = checkins?.length ?? assetIds?.length ?? 0;
  const plural = touchedCount === 1 ? "" : "s";

  const notificationMessage = result.isComplete
    ? `已归还 ${touchedCount} 台设备并完成预约。`
    : `已从预约归还 ${touchedCount} 台设备。`;

  sendNotification({
    title: result.isComplete ? "预约已完成" : "设备已归还",
    message: notificationMessage,
    icon: { name: "success", variant: "success" },
    senderId: authSession.userId,
  });

  if (returnJson) {
    return payload({
      success: true,
      message: `已归还 ${touchedCount} 台设备`,
    });
  }

  return redirect(`/bookings/${bookingId}`);
}

export async function getPartiallyCheckedOutAssetIds({
  bookingId,
  organizationId,
}: {
  bookingId: string;
  organizationId: string;
}): Promise<string[]> {
  const partialCheckouts = await db.partialBookingCheckout.findMany({
    where: { bookingId, booking: { organizationId } },
    select: { assetIds: true },
  });

  const allAssetIds = partialCheckouts.flatMap((pc) => pc.assetIds);
  return [...new Set(allAssetIds)];
}

export async function getDetailedPartialCheckoutData({
  bookingId,
  organizationId,
}: {
  bookingId: string;
  organizationId: string;
}) {
  const partialCheckouts = await db.partialBookingCheckout.findMany({
    where: { bookingId, booking: { organizationId } },
    include: {
      checkedOutBy: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          displayName: true,
          profilePicture: true,
        },
      },
    },
    orderBy: { checkoutTimestamp: "asc" },
  });

  const assetCheckoutRecord: Record<
    string,
    {
      checkoutDate: Date;
      checkedOutBy: {
        id: string;
        firstName: string | null;
        lastName: string | null;
        displayName: string | null;
        profilePicture: string | null;
      };
    }
  > = {};

  const checkedOutAssetIds: string[] = [];

  partialCheckouts.forEach((checkout) => {
    checkout.assetIds.forEach((assetId) => {
      if (!assetCheckoutRecord[assetId]) {
        assetCheckoutRecord[assetId] = {
          checkoutDate: checkout.checkoutTimestamp,
          checkedOutBy: checkout.checkedOutBy,
        };
        checkedOutAssetIds.push(assetId);
      }
    });
  });

  return {
    checkedOutAssetIds,
    partialCheckoutDetails: assetCheckoutRecord,
  };
}

export type PartialCheckoutDetailsType = Record<
  string,
  {
    checkoutDate: Date | string;
    checkedOutBy: {
      id: string;
      firstName: string | null;
      lastName: string | null;
      displayName: string | null;
      profilePicture: string | null;
    };
  }
>;

export async function checkoutAssets({
  formData,
  request,
  bookingId,
  organizationId,
  userId,
  authSession,
  provenance,
}: {
  formData: FormData;
  request: Request;
  bookingId: string;
  organizationId: string;
  userId: string;
  authSession: AuthSession;
  provenance: BookingMethodProvenance;
}) {
  const {
    assetIds,
    checkouts,
    selectedBookingAssetIds,
    checkoutIntentChoice,
    returnJson,
  } = parseData(
    formData,
    partialCheckoutAssetsSchema.extend({
      checkoutIntentChoice: z.nativeEnum(CheckoutIntentEnum).optional(),
      returnJson: z
        .string()
        .optional()
        .transform((val) => val === "true"),
    })
  );

  if (
    (!assetIds || assetIds.length === 0) &&
    (!checkouts || checkouts.length === 0)
  ) {
    throw new ShelfError({
      cause: null,
      status: 400,
      label,
      message: "No assets provided for check-out.",
      shouldBeCaptured: false,
    });
  }

  const hints = getClientHint(request);

  const result = await partialCheckoutBooking({
    id: bookingId,
    organizationId,
    assetIds,
    checkouts,
    userId,
    hints,
    intentChoice: checkoutIntentChoice,
    provenance: withSelectedBookingAssetIds(
      provenance,
      selectedBookingAssetIds,
      (checkouts ?? []).map((checkout) => checkout.bookingAssetId)
    ),
    sourceLocations: parseSourceLocationsFromFormData(formData),
  });

  return respondToPartialCheckout({
    result,
    bookingId,
    authSession,
    returnJson,
  });
}

function withSelectedBookingAssetIds(
  provenance: BookingMethodProvenance,
  selectedBookingAssetIds: string[] | undefined,
  batchBookingAssetIds: BatchSliceId[]
): BookingMethodProvenance {
  const ticked = narrowSelectedBookingAssetIds(
    selectedBookingAssetIds,
    batchBookingAssetIds
  );
  if (ticked.length === 0) return provenance;
  return {
    ...provenance,
    selectedBookingAssetIds: [
      ...(provenance.selectedBookingAssetIds ?? []),
      ...ticked,
    ],
  };
}

function respondToPartialCheckout({
  result,
  bookingId,
  authSession,
  returnJson,
}: {
  result: Awaited<ReturnType<typeof partialCheckoutBooking>>;
  bookingId: string;
  authSession: AuthSession;
  returnJson: boolean;
}) {
  const count = result.checkedOutAssetCount;
  const notificationMessage = result.isComplete
    ? `已借出 ${count} 台设备并开始预约。`
    : `已从预约借出 ${count} 台设备。`;

  sendNotification({
    title: result.isComplete ? "预约已借出" : "设备已借出",
    message: notificationMessage,
    icon: { name: "success", variant: "success" },
    senderId: authSession.userId,
  });

  if (returnJson) {
    return payload({
      success: true,
      message: `已借出 ${count} 台设备`
    });
  }

  return redirect(`/bookings/${bookingId}`);
}

export async function getRemainingCheckoutAssetIds({
  bookingId,
  organizationId,
}: {
  bookingId: string;
  organizationId: string;
}): Promise<string[]> {
  const booking = await bookingDb
    .findUniqueOrThrow({
      where: { id: bookingId, organizationId },
      select: {
        bookingAssets: {
          select: {
            asset: { select: { id: true, status: true } },
          },
        },
        partialCheckins: { select: { assetIds: true } },
      },
    })
    .catch((cause) => {
      throw new ShelfError({
        cause,
        status: 404,
        label,
        message:
          "Booking not found, are you sure it exists in current workspace?",
        shouldBeCaptured: !isNotFoundError(cause),
      });
    });

  const checkedInAssetIds = new Set(
    booking.partialCheckins.flatMap((checkin) => checkin.assetIds)
  );

  const uniqueAssets = new Map<string, { id: string; status: AssetStatus }>();
  for (const ba of booking.bookingAssets) {
    if (!uniqueAssets.has(ba.asset.id)) {
      uniqueAssets.set(ba.asset.id, ba.asset);
    }
  }

  return [...uniqueAssets.values()]
    .filter(
      (asset) =>
        asset.status === AssetStatus.AVAILABLE &&
        !checkedInAssetIds.has(asset.id)
    )
    .map((asset) => asset.id);
}

export async function getRemainingCheckoutPayload({
  bookingId,
  organizationId,
}: {
  bookingId: string;
  organizationId: string;
}): Promise<{ assetIds: string[]; checkouts: CheckoutDispositionInput[] }> {
  const booking = await bookingDb
    .findUniqueOrThrow({
      where: { id: bookingId, organizationId },
      select: {
        bookingAssets: {
          select: {
            id: true,
            asset: { select: { id: true, status: true, type: true } },
          },
        },
        partialCheckins: { select: { assetIds: true } },
      },
    })
    .catch((cause) => {
      throw new ShelfError({
        cause,
        status: 404,
        label,
        message:
          "Booking not found, are you sure it exists in current workspace?",
        shouldBeCaptured: !isNotFoundError(cause),
      });
    });

  const checkedInAssetIds = new Set(
    booking.partialCheckins.flatMap((checkin) => checkin.assetIds)
  );

  const individualAssetIds: string[] = [];
  const seenIndividual = new Set<string>();
  const checkouts: CheckoutDispositionInput[] = [];

  for (const ba of booking.bookingAssets) {
    if (checkedInAssetIds.has(ba.asset.id)) continue;

    if (ba.asset.type === AssetType.QUANTITY_TRACKED) {
      const sliceRemaining = await computeBookingAssetSliceRemainingToCheckOut(
        db,
        bookingId,
        ba.id
      );
      if (sliceRemaining > 0) {
        checkouts.push({
          assetId: ba.asset.id,
          bookingAssetId: ba.id,
          quantity: sliceRemaining,
        });
      }
      continue;
    }

    if (ba.asset.status !== AssetStatus.AVAILABLE) continue;
    if (seenIndividual.has(ba.asset.id)) continue;
    seenIndividual.add(ba.asset.id);
    individualAssetIds.push(ba.asset.id);
  }

  return { assetIds: individualAssetIds, checkouts };
}

export async function checkoutRemainingAssets({
  formData,
  request,
  bookingId,
  organizationId,
  userId,
  authSession,
  provenance,
}: {
  formData: FormData;
  request: Request;
  bookingId: string;
  organizationId: string;
  userId: string;
  authSession: AuthSession;
  provenance: BookingMethodProvenance;
}) {
  const { checkoutIntentChoice, returnJson } = parseData(
    formData,
    z.object({
      checkoutIntentChoice: z.nativeEnum(CheckoutIntentEnum).optional(),
      returnJson: z
        .string()
        .optional()
        .transform((val) => val === "true"),
    })
  );

  const { assetIds, checkouts } = await getRemainingCheckoutPayload({
    bookingId,
    organizationId,
  });

  if (assetIds.length === 0 && checkouts.length === 0) {
    throw new ShelfError({
      cause: null,
      status: 400,
      label,
      title: "Nothing left to check out",
      message: "There are no remaining items to check out for this booking.",
      shouldBeCaptured: false,
    });
  }

  const hints = getClientHint(request);

  const result = await partialCheckoutBooking({
    id: bookingId,
    organizationId,
    assetIds,
    checkouts,
    userId,
    hints,
    intentChoice: checkoutIntentChoice,
    provenance,
    sourceLocations: parseSourceLocationsFromFormData(formData),
  });

  return respondToPartialCheckout({
    result,
    bookingId,
    authSession,
    returnJson,
  });
}

export async function getOngoingBookingForAsset({
  assetId,
  organizationId,
}: {
  assetId: Asset["id"];
  organizationId: Asset["organizationId"];
}) {
  try {
    const booking = await bookingDb.findFirst({
      where: {
        status: { in: [BookingStatus.ONGOING, BookingStatus.OVERDUE] },
        organizationId,
        bookingAssets: { some: { assetId } },
        partialCheckins: { none: { assetIds: { has: assetId } } },
      },
      select: {
        id: true,
        name: true,
        custodianUserId: true,
        custodianTeamMember: { select: { userId: true } },
      },
    });

    return booking;
  } catch (cause) {
    throw new ShelfError({
      cause,
      label,
      message: isLikeShelfError(cause)
        ? cause.message
        : "Something went wrong while getting ongoing booking for asset.",
    });
  }
}

export async function updateBookingNotificationRecipients({
  bookingId,
  organizationId,
  teamMemberIds,
}: {
  bookingId: string;
  organizationId: string;
  teamMemberIds: string[];
}) {
  try {
    const validTeamMembers = await db.teamMember.findMany({
      where: {
        id: { in: teamMemberIds },
        organizationId,
        user: { isNot: null },
      },
      select: { id: true },
    });
    const validTeamMemberIds = validTeamMembers.map((m) => m.id);

    return await bookingDb.update({
      where: { id: bookingId, organizationId },
      data: {
        notificationRecipients: {
          set: validTeamMemberIds.map((id) => ({ id })),
        },
      },
    });
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: "Failed to update booking notification recipients",
      additionalData: { bookingId, organizationId, teamMemberIds },
      label,
    });
  }
}

export { bookingDraftVisibilityClause };
