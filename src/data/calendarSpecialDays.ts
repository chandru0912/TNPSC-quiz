/**
 * Holidays and special days shown in the calendar week view.
 *
 * Sources (checked 28 Dec 2026):
 * - Tamil Nadu public holidays, Dec 2026: Government of Tamil Nadu
 *   G.O. (Ms.) No. 708, Public (Miscellaneous) Department, 11 Nov 2025
 *   (Christmas, 25 Dec 2026, is the only TN public holiday left in Dec 2026).
 * - Tamil Nadu public holidays, 2027: Government of Tamil Nadu
 *   G.O. (Ms.) No. 613, Public (Miscellaneous) Department, 6 Oct 2026,
 *   Tamil Nadu Government Gazette Extraordinary No. 437
 *   (24 entries; Independence Day and Milad-un-Nabi share 15 Aug 2027,
 *   and 1 Apr 2027 is for commercial/co-operative banks only).
 *   Moon-sighting dates (Ramzan, Bakrid, Muharram, Milad-un-Nabi) are the
 *   notified dates and can be revised by a later government notification.
 * - Annual important days: fixed-date national observances commonly asked
 *   in TNPSC/competitive exams (e.g. National Youth Day 12 Jan,
 *   National Voters' Day 25 Jan, National Science Day 28 Feb,
 *   Constitution Day 26 Nov). These are observances, not holidays.
 *
 * Update this list when the Tamil Nadu government notifies a new year.
 */

/** Exact-date holidays, keyed by YYYY-MM-DD. */
export const CALENDAR_HOLIDAYS: Record<string, string> = {
  '2026-12-25': 'Christmas',
  '2027-01-01': "New Year's Day",
  '2027-01-15': 'Pongal',
  '2027-01-16': 'Thiruvalluvar Day',
  '2027-01-17': 'Uzhavar Thirunal',
  '2027-01-22': 'Thai Poosam',
  '2027-01-26': 'Republic Day',
  '2027-03-10': 'Ramzan (Idu\u2019l Fitr)',
  '2027-03-26': 'Good Friday',
  '2027-04-01': 'Annual closing of accounts (banks only)',
  '2027-04-07': "Telugu New Year's Day",
  '2027-04-14': "Tamil New Year's Day / Dr. B. R. Ambedkar's Birthday",
  '2027-04-19': 'Mahaveer Jayanthi',
  '2027-05-01': 'May Day',
  '2027-05-17': 'Bakrid (Idul Zuha)',
  '2027-06-15': 'Muharram (Yoom-E-Shahadath)',
  '2027-08-15': "Independence Day / Milad-un-Nabi (Prophet's Birthday)",
  '2027-08-25': 'Krishna Jayanthi',
  '2027-09-04': 'Vinayakar Chathurthi',
  '2027-10-02': 'Gandhi Jayanthi',
  '2027-10-08': 'Ayutha Pooja',
  '2027-10-09': 'Vijaya Dasami',
  '2027-10-28': 'Deepavali',
  '2027-12-25': 'Christmas',
}

/** Fixed annual important days (observances), keyed by MM-DD. */
export const CALENDAR_IMPORTANT_DAYS: Record<string, string> = {
  '01-12': 'National Youth Day',
  '01-25': "National Voters' Day",
  '02-28': 'National Science Day',
  '03-08': "International Women's Day",
  '05-11': 'National Technology Day',
  '06-05': 'World Environment Day',
  '08-23': 'National Space Day',
  '08-29': 'National Sports Day',
  '09-05': "Teachers' Day",
  '11-14': "Children's Day",
  '11-26': 'Constitution Day',
}

export interface CalendarSpecialDay {
  name: string
  kind: 'holiday' | 'important-day'
}

/** Holiday or important day for a YYYY-MM-DD date, if any. */
export const getCalendarSpecialDay = (
  dateValue: string,
): CalendarSpecialDay | null => {
  const holiday = CALENDAR_HOLIDAYS[dateValue]
  if (holiday) return { name: holiday, kind: 'holiday' }
  const importantDay = CALENDAR_IMPORTANT_DAYS[dateValue.slice(5)]
  if (importantDay) return { name: importantDay, kind: 'important-day' }
  return null
}
