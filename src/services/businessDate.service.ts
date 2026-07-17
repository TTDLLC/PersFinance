const businessTimeZone = "America/Detroit";
const dayMs = 24 * 60 * 60 * 1000;

export const getLocalBusinessDate = (date = new Date()) => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: businessTimeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(date);
  const part = (type: string) => parts.find((item) => item.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
};

const utcDay = (dateValue: string) => {
  const [year, month, day] = dateValue.split("-").map(Number);
  return Date.UTC(year, month - 1, day);
};

export const calendarDaysBefore = (dateValue: string, businessDate = getLocalBusinessDate()) =>
  Math.round((utcDay(businessDate) - utcDay(dateValue)) / dayMs);

export const isStatementAttentionNeeded = (lastReconciledDate: string | null | undefined, businessDate = getLocalBusinessDate()) =>
  !lastReconciledDate || calendarDaysBefore(lastReconciledDate, businessDate) > 30;
