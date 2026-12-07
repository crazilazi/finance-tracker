// What a push reminder says, worked out from the same data the Upcoming card
// shows (getReminders). No dependencies, so this runs on the server and under
// node:test.
//
// A notification can be read on a locked phone, so the text never contains an
// amount, and when category names are masked in the settings it contains no
// names either.

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const idOf = (value) => String(value ?? '').toLowerCase();

/** How many reminders a notification lists before "and N more". */
export const MAX_LINES = 4;

/**
 * The things worth a notification on the day `reminders.asOf`, as
 * [{ key, text }]. Each key names one moment of one item, so that moment is
 * announced once however often this runs:
 *
 *   card      3 days before the due date, the day before, and on the day,
 *             unless this month's bill is already marked paid
 *   yearly    the month before it is due, and again in the month it is due
 *             (it drops out once this year's entry is recorded)
 *   budget    when a category reaches 80% of its budget, and when it goes over
 *   unpaid    from the 15th, and again in the last three days of the month,
 *             while entries of this month are still pending
 *
 * A stage that was missed (the job did not run that day) is announced the
 * next time it runs, as long as the item is still in that stage.
 */
export function reminderEvents(reminders, { maskNames = false } = {}) {
  const events = [];
  if (!reminders) return events;

  for (const card of reminders.cards || []) {
    if (card.paidThisMonth) continue;
    const days = Number(card.daysUntil);
    if (!Number.isFinite(days) || days > 3) continue;
    const stage = days <= 0 ? 'due' : days === 1 ? 'd1' : 'd3';
    const when = days <= 0 ? 'is due today' : days === 1 ? 'is due tomorrow' : `is due in ${days} days`;
    events.push({
      key: `card:${idOf(card.categoryId)}:${card.dueDate}:${stage}`,
      text: `${maskNames ? 'A card payment' : card.category} ${when}`,
    });
  }

  for (const item of reminders.yearly || []) {
    const away = Number(item.monthsAway);
    if (!Number.isFinite(away) || away > 1) continue;
    const stage = away <= 0 ? 'now' : 'next';
    const when = away < 0 ? 'was due last month' : away === 0 ? 'is due this month' : 'is due next month';
    events.push({
      key: `yearly:${idOf(item.categoryId)}:${item.nextMonth}:${stage}`,
      text: `${maskNames ? 'A yearly payment' : item.category} ${when}`,
    });
  }

  for (const budget of reminders.budgets || []) {
    const pct = Number(budget.pct);
    if (!Number.isFinite(pct) || pct < 80) continue;
    const over = pct >= 100;
    events.push({
      key: `budget:${idOf(budget.categoryId)}:${budget.month}:${over ? 'over' : 'near'}`,
      text: `${maskNames ? 'A category' : budget.category} ${over ? 'is over its budget' : 'is close to its budget'}`,
    });
  }

  const unpaid = (reminders.unpaid || []).length;
  const [year, month, day] = String(reminders.asOf || '').split('-').map(Number);
  if (unpaid > 0 && year && month && day) {
    const lastDay = new Date(year, month, 0).getDate();
    const stage = day >= lastDay - 2 ? 'end' : day >= 15 ? 'mid' : null;
    if (stage) {
      events.push({
        key: `unpaid:${String(reminders.asOf).slice(0, 7)}:${stage}`,
        text: `${unpaid} ${unpaid === 1 ? 'entry' : 'entries'} for ${MONTHS[month - 1]} ${unpaid === 1 ? 'is' : 'are'} still unpaid`,
      });
    }
  }

  return events;
}

/**
 * One notification for the events not announced yet: { keys, title, body },
 * or null when there is nothing new. sentKeys: a Set of keys already sent.
 */
export function reminderDigest(events, sentKeys = new Set()) {
  const fresh = events.filter(e => !sentKeys.has(e.key));
  if (fresh.length === 0) return null;
  // Masked names can make several lines read the same; say each once
  const lines = [...new Set(fresh.map(e => e.text))];
  const shown = lines.slice(0, MAX_LINES);
  if (lines.length > MAX_LINES) shown.push(`and ${lines.length - MAX_LINES} more`);
  return { keys: fresh.map(e => e.key), title: 'Finance Tracker', body: shown.join('\n') };
}
