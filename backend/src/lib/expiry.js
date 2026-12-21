import { diffDays, formatDateOnly, todayDateString } from './date.js';

export const EXPIRY_THRESHOLDS = {
  URGENT_DAYS: 7,
  EXPIRING_SOON_DAYS: 30,
};

export const EXPIRY_STATUS = {
  SAFE: 'SAFE',
  EXPIRING_SOON: 'EXPIRING_SOON',
  URGENT: 'URGENT',
  EXPIRES_TODAY: 'EXPIRES_TODAY',
  EXPIRED: 'EXPIRED',
};

export const EXPIRY_STATUS_LABELS = {
  SAFE: 'Safe',
  EXPIRING_SOON: 'Expiring soon',
  URGENT: 'Urgent',
  EXPIRES_TODAY: 'Expires today',
  EXPIRED: 'Expired',
};

// Notification milestones in ascending urgency order (checked from most urgent downward).
export const EXPIRY_MILESTONES = [
  { maxDays: -1, code: 'EXPIRED', label: 'Expired' },
  { maxDays: 0, code: 'EXPIRES_TODAY', label: 'Expires today' },
  { maxDays: 1, code: 'DAYS_1', label: 'Expires tomorrow' },
  { maxDays: 3, code: 'DAYS_3', label: 'Expires within 3 days' },
  { maxDays: 7, code: 'DAYS_7', label: 'Expires within 7 days' },
  { maxDays: 14, code: 'DAYS_14', label: 'Expires within 14 days' },
  { maxDays: 30, code: 'DAYS_30', label: 'Expires within 30 days' },
];

/**
 * Dynamically calculate expiry status and days remaining from an expiry date string/Date.
 * Never persisted in the database so status stays accurate every calendar day in Asia/Kolkata.
 */
export function computeExpiryInfo(expiryDateValue, referenceToday = todayDateString()) {
  const expiryDate = formatDateOnly(expiryDateValue);
  if (!expiryDate) return null;

  const daysRemaining = diffDays(referenceToday, expiryDate);

  let status;
  if (daysRemaining < 0) {
    status = EXPIRY_STATUS.EXPIRED;
  } else if (daysRemaining === 0) {
    status = EXPIRY_STATUS.EXPIRES_TODAY;
  } else if (daysRemaining <= EXPIRY_THRESHOLDS.URGENT_DAYS) {
    status = EXPIRY_STATUS.URGENT;
  } else if (daysRemaining <= EXPIRY_THRESHOLDS.EXPIRING_SOON_DAYS) {
    status = EXPIRY_STATUS.EXPIRING_SOON;
  } else {
    status = EXPIRY_STATUS.SAFE;
  }

  return {
    expiryDate,
    daysRemaining,
    status,
    statusLabel: EXPIRY_STATUS_LABELS[status],
  };
}

/**
 * Return the most urgent notification milestone reached for the given expiry date,
 * or null if the item is still beyond the configured alert horizon.
 *
 * Key includes the expiry date so corrected dates can re-alert cleanly while
 * identical (purchaseItemId, milestoneKey) pairs are strictly deduplicated.
 */
export function getExpiryMilestone(expiryDateValue, referenceToday = todayDateString()) {
  const info = computeExpiryInfo(expiryDateValue, referenceToday);
  if (!info) return null;

  for (const milestone of EXPIRY_MILESTONES) {
    if (info.daysRemaining <= milestone.maxDays) {
      return {
        ...info,
        milestoneCode: milestone.code,
        milestoneKey: `${milestone.code}:${info.expiryDate}`,
        milestoneLabel: milestone.label,
      };
    }
  }

  return null;
}

export function buildExpiryAlertCopy({ productName, purchaseNumber, remainingQty, unitOfMeasure, milestone }) {
  const qtyText = `${Number(remainingQty)} ${unitOfMeasure}`;
  let title;
  let timing;

  if (milestone.daysRemaining < 0) {
    const overdue = Math.abs(milestone.daysRemaining);
    title = `Expired: ${productName}`;
    timing = `expired ${overdue} ${overdue === 1 ? 'day' : 'days'} ago (${milestone.expiryDate})`;
  } else if (milestone.daysRemaining === 0) {
    title = `Expires today: ${productName}`;
    timing = `expires today (${milestone.expiryDate})`;
  } else if (milestone.daysRemaining === 1) {
    title = `Expires tomorrow: ${productName}`;
    timing = `expires tomorrow (${milestone.expiryDate})`;
  } else {
    title = `Expiring in ${milestone.daysRemaining} days: ${productName}`;
    timing = `expires on ${milestone.expiryDate} (${milestone.daysRemaining} days remaining)`;
  }

  return {
    title: title.slice(0, 180),
    message: `${qtyText} remaining from purchase ${purchaseNumber} ${timing}.`,
  };
}
