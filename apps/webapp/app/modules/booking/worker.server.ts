import { BookingStatus } from "@prisma/client";
import type PgBoss from "pg-boss";
import { db } from "~/database/db.server";
import { bookingUpdatesTemplateString } from "~/emails/bookings-updates-template";
import { sendEmail } from "~/emails/mail.server";
import { bookingEmailSubject } from "~/modules/push/messages";
import {
  BOOKING_APPROVAL_SWITCHES_SELECT,
  isBookingApprovalEnabled,
  isBookingPendingApproval,
} from "~/utils/bookings";
import { getTimeRemainingMessage } from "~/utils/date-fns";
import { resolveFormatPrefs } from "~/utils/date-format";
import { isNotFoundError, ShelfError } from "~/utils/error";
import { Logger } from "~/utils/logger";
import { wrapBookingStatusForNote } from "~/utils/markdoc-wrappers";
import { QueueNames, scheduler } from "~/utils/scheduler.server";
import { resolveUserDisplayName } from "~/utils/user";
import {
  BOOKING_INCLUDE_FOR_EMAIL,
  BOOKING_SCHEDULER_EVENTS_ENUM,
} from "./constants";
import {
  checkoutReminderEmailContent,
  overdueBookingEmailContent,
  sendCheckinReminder,
} from "./email-helpers";
import { getBookingNotificationRecipients } from "./notification-recipients.server";
import { sendBookingPushToCustodian } from "./push.server";
import {
  createStatusTransitionNote,
  scheduleExpiryArchiveJob,
  scheduleNextBookingJob,
} from "./service.server";
import type { SchedulerData } from "./types";
import { recordEvent } from "../activity-event/service.server";
import { createSystemBookingNote } from "../booking-note/service.server";

const checkoutReminder = async ({ data }: PgBoss.Job<SchedulerData>) => {
  const booking = await db.booking
    .findFirstOrThrow({
      where: { id: data.id },
      include: BOOKING_INCLUDE_FOR_EMAIL,
    })
    .catch((cause) => {
      throw new ShelfError({
        cause,
        message: "Booking not found",
        additionalData: { data, work: data.eventType },
        label: "Booking",
        shouldBeCaptured: !isNotFoundError(cause),
      });
    });

  const approvalSwitches =
    booking.status === BookingStatus.RESERVED
      ? await db.bookingSettings.findUnique({
          where: { organizationId: booking.organizationId },
          select: BOOKING_APPROVAL_SWITCHES_SELECT,
        })
      : null;
  const isPendingApproval = isBookingPendingApproval({
    status: booking.status,
    approvedAt: booking.approvedAt,
    requireBookingApproval: isBookingApprovalEnabled(approvalSwitches),
  });
  if (
    booking.status === BookingStatus.RESERVED &&
    !isPendingApproval &&
    booking.from &&
    booking.to
  ) {
    const recipients = await getBookingNotificationRecipients({
      booking,
      eventType: "CHECKOUT_REMINDER",
      organizationId: booking.organizationId,
      isScheduledJob: true,
    });

    if (recipients.length > 0) {
      const custodian =
        resolveUserDisplayName(booking.custodianUser) ||
        (booking.custodianTeamMember?.name as string);

      const subject = bookingEmailSubject("CHECKOUT_REMINDER", booking.name);

      for (const recipient of recipients) {
        const recipientPrefs = resolveFormatPrefs(recipient, data.hints);

        const text = checkoutReminderEmailContent({
          bookingName: booking.name,
          assetsCount: booking._count.bookingAssets,
          custodian,
          from: booking.from,
          to: booking.to,
          bookingId: booking.id,
          prefs: recipientPrefs,
          customEmailFooter: booking.organization.customEmailFooter,
        });

        const html = await bookingUpdatesTemplateString({
          booking,
          heading: `Your booking is due for checkout in ${getTimeRemainingMessage(
            new Date(booking.from),
            new Date()
          )}.`,
          assetCount: booking._count.bookingAssets,
          prefs: recipientPrefs,
          recipientReason: recipient.reason,
          recipientEmail: recipient.email,
        });

        sendEmail({
          to: recipient.email,
          subject,
          text,
          html,
        });
      }

      sendBookingPushToCustodian({
        eventType: "CHECKOUT_REMINDER",
        booking,
        recipients,
        hints: data.hints,
        actorUserId: undefined,
      });
    }
  }
};

const checkinReminder = async ({ data }: PgBoss.Job<SchedulerData>) => {
  const booking = await db.booking
    .findFirstOrThrow({
      where: { id: data.id },
      include: BOOKING_INCLUDE_FOR_EMAIL,
    })
    .catch((cause) => {
      throw new ShelfError({
        cause,
        message: "Booking not found",
        additionalData: { data, work: data.eventType },
        label: "Booking",
        shouldBeCaptured: !isNotFoundError(cause),
      });
    });

  if (booking.to && booking.status === BookingStatus.ONGOING) {
    const when = new Date(booking.to);
    await scheduleNextBookingJob({
      data: {
        ...data,
        eventType: BOOKING_SCHEDULER_EVENTS_ENUM.overdueHandler,
      },
      when,
    });
  }

  if (booking.from && booking.to && booking.status === BookingStatus.ONGOING) {
    await sendCheckinReminder(
      booking,
      booking._count.bookingAssets,
      data.hints,
      booking.organizationId
    );
  }
};

const overdueHandler = async ({ data }: PgBoss.Job<SchedulerData>) => {
  const booking = await db.booking
    .update({
      where: { id: data.id, status: BookingStatus.ONGOING },
      data: { status: BookingStatus.OVERDUE },
      include: BOOKING_INCLUDE_FOR_EMAIL,
    })
    .catch((cause) => {
      throw new ShelfError({
        cause,
        message: "Booking update failed",
        additionalData: { data, work: data.eventType },
        label: "Booking",
      });
    });

  if (booking.status !== BookingStatus.OVERDUE) {
    Logger.warn(
      `ignoring overdueReminder for booking with id ${data.id}, as its not in overdue status`
    );
    return;
  }

  const fromStatusBadge = wrapBookingStatusForNote(
    "ONGOING",
    booking.custodianUserId || undefined
  );
  const toStatusBadge = wrapBookingStatusForNote(
    "OVERDUE",
    booking.custodianUserId || undefined
  );

  await createSystemBookingNote({
    bookingId: booking.id,
    organizationId: booking.organizationId,
    content: `Booking became overdue. Status changed from ${fromStatusBadge} to ${toStatusBadge}`,
  });

  const recipients = await getBookingNotificationRecipients({
    booking,
    eventType: "OVERDUE",
    organizationId: booking.organizationId,
    isScheduledJob: true,
  });

  if (recipients.length > 0) {
    const custodian =
      resolveUserDisplayName(booking.custodianUser) ||
      (booking.custodianTeamMember?.name as string);

    const subject = bookingEmailSubject("OVERDUE", booking.name);

    for (const recipient of recipients) {
      const recipientPrefs = resolveFormatPrefs(recipient, data.hints);

      const text = overdueBookingEmailContent({
        bookingName: booking.name,
        assetsCount: booking._count.bookingAssets,
        custodian,
        from: booking.from as Date,
        to: booking.to as Date,
        bookingId: booking.id,
        prefs: recipientPrefs,
        customEmailFooter: booking.organization.customEmailFooter,
      });

      const html = await bookingUpdatesTemplateString({
        booking,
        heading: `You have passed the deadline for checking in your booking "${booking.name}".`,
        assetCount: booking._count.bookingAssets,
        prefs: recipientPrefs,
        recipientReason: recipient.reason,
        recipientEmail: recipient.email,
      });

      sendEmail({
        to: recipient.email,
        subject,
        text,
        html,
      });
    }

    sendBookingPushToCustodian({
      eventType: "OVERDUE",
      booking,
      recipients,
      hints: data.hints,
      actorUserId: undefined,
    });
  }
};

const autoArchiveHandler = async ({ data }: PgBoss.Job<SchedulerData>) => {
  try {
    const booking = await db.booking.findUnique({
      where: { id: data.id },
      select: {
        id: true,
        status: true,
        custodianUserId: true,
        organizationId: true,
      },
    });

    if (!booking) {
      Logger.warn(
        `Auto-archive: Booking ${data.id} not found, skipping archive`
      );
      return;
    }

    if (booking.status !== BookingStatus.COMPLETE) {
      Logger.info(
        `Auto-archive: Booking ${data.id} is no longer COMPLETE (status: ${booking.status}), skipping archive`
      );
      return;
    }

    const bookingSettings = await db.bookingSettings.findUnique({
      where: { organizationId: booking.organizationId },
      select: { autoArchiveBookings: true },
    });

    if (!bookingSettings?.autoArchiveBookings) {
      Logger.info(
        `Auto-archive: Auto-archive is disabled for organization ${booking.organizationId}, skipping booking ${data.id}`
      );
      return;
    }

    const now = new Date();
    const updatedBooking = await db.booking
      .update({
        where: { id: booking.id, status: BookingStatus.COMPLETE },
        data: {
          status: BookingStatus.ARCHIVED,
          autoArchivedAt: now,
        },
      })
      .catch(() => null);

    if (!updatedBooking) {
      Logger.info(
        `Auto-archive: Booking ${data.id} was modified concurrently, skipping archive`
      );
      return;
    }

    await createStatusTransitionNote({
      bookingId: booking.id,
      organizationId: booking.organizationId,
      fromStatus: BookingStatus.COMPLETE,
      toStatus: BookingStatus.ARCHIVED,
      custodianUserId: booking.custodianUserId || undefined,
    });

    Logger.info(`Auto-archived booking ${booking.id}`);
  } catch (cause) {
    Logger.error(
      new ShelfError({
        cause,
        message: "Failed to auto-archive booking",
        additionalData: { bookingId: data.id },
        label: "Booking",
      })
    );
  }
};

const autoArchiveExpiredHandler = async ({
  data,
}: PgBoss.Job<SchedulerData>) => {
  try {
    const booking = await db.booking.findUnique({
      where: { id: data.id },
      select: {
        id: true,
        status: true,
        to: true,
        custodianUserId: true,
        organizationId: true,
      },
    });

    if (!booking) {
      Logger.warn(
        `Auto-archive-expired: Booking ${data.id} not found, skipping`
      );
      return;
    }

    if (booking.status !== BookingStatus.RESERVED) {
      Logger.info(
        `Auto-archive-expired: Booking ${data.id} is no longer RESERVED (status: ${booking.status}), skipping`
      );
      return;
    }

    const bookingSettings = await db.bookingSettings.findUnique({
      where: { organizationId: booking.organizationId },
      select: { autoArchiveExpiredReservations: true, autoArchiveDays: true },
    });

    if (!bookingSettings?.autoArchiveExpiredReservations) {
      Logger.info(
        `Auto-archive-expired: setting disabled for organization ${booking.organizationId}, skipping booking ${data.id}`
      );
      return;
    }

    const archiveAfter = new Date(booking.to);
    archiveAfter.setDate(
      archiveAfter.getDate() + bookingSettings.autoArchiveDays
    );
    const now = new Date();
    if (archiveAfter > now) {
      Logger.info(
        `Auto-archive-expired: Booking ${
          data.id
        } not due yet, rescheduling for ${archiveAfter.toISOString()}`
      );
      await scheduleExpiryArchiveJob({
        bookingId: booking.id,
        to: booking.to,
        autoArchiveDays: bookingSettings.autoArchiveDays,
        hints: data.hints,
        dedupe: false,
      });
      return;
    }

    const updatedBooking = await db.booking
      .update({
        where: { id: booking.id, status: BookingStatus.RESERVED },
        data: {
          status: BookingStatus.ARCHIVED,
          archivedWithoutCheckin: true,
          autoArchivedAt: now,
        },
      })
      .catch(() => null);

    if (!updatedBooking) {
      Logger.info(
        `Auto-archive-expired: Booking ${data.id} was modified concurrently, skipping`
      );
      return;
    }

    await createStatusTransitionNote({
      bookingId: booking.id,
      organizationId: booking.organizationId,
      fromStatus: BookingStatus.RESERVED,
      toStatus: BookingStatus.ARCHIVED,
      custodianUserId: booking.custodianUserId || undefined,
    });

    try {
      await recordEvent({
        organizationId: booking.organizationId,
        actorUserId: null,
        action: "BOOKING_ARCHIVED",
        entityType: "BOOKING",
        entityId: booking.id,
        bookingId: booking.id,
      });
    } catch (cause) {
      Logger.error(
        new ShelfError({
          cause,
          message:
            "Failed to record BOOKING_ARCHIVED event for an auto-archived expired reservation",
          additionalData: { bookingId: booking.id },
          label: "Booking",
        })
      );
    }

    Logger.info(`Auto-archived expired reservation ${booking.id}`);
  } catch (cause) {
    Logger.error(
      new ShelfError({
        cause,
        message: "Failed to auto-archive expired reservation",
        additionalData: { bookingId: data.id },
        label: "Booking",
      })
    );
  }
};

const event2HandlerMap: Record<
  BOOKING_SCHEDULER_EVENTS_ENUM,
  (job: PgBoss.Job<SchedulerData>) => Promise<void>
> = {
  [BOOKING_SCHEDULER_EVENTS_ENUM.checkoutReminder]: checkoutReminder,
  [BOOKING_SCHEDULER_EVENTS_ENUM.checkinReminder]: checkinReminder,
  [BOOKING_SCHEDULER_EVENTS_ENUM.overdueHandler]: overdueHandler,
  [BOOKING_SCHEDULER_EVENTS_ENUM.autoArchiveHandler]: autoArchiveHandler,
  [BOOKING_SCHEDULER_EVENTS_ENUM.autoArchiveExpiredHandler]:
    autoArchiveExpiredHandler,
};

export const registerBookingWorkers = async () => {
  await scheduler.work<SchedulerData>(QueueNames.bookingQueue, async (job) => {
    const handler = event2HandlerMap[job.data.eventType];
    if (typeof handler != "function") {
      Logger.error(
        new ShelfError({
          cause: null,
          message: "Wrong event type received for the scheduled worker",
          additionalData: { job },
          label: "Booking",
        })
      );
      return;
    }
    try {
      await handler(job);
    } catch (cause) {
      Logger.error(
        new ShelfError({
          cause,
          message: "Something went wrong while executing scheduled work.",
          additionalData: { data: job.data, work: job.data.eventType },
          label: "Booking",
        })
      );
    }
  });
};
