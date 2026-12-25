// Today where the user is, as YYYY-MM-DD. new Date().toISOString() gives the day in London: from 6 PM in Chicago that is already
// tomorrow. So a price watch stopped on the evening before its last day was over, and the weekly shopping list ran twice on its day
// (found 2026-12-24; the same mistake was fixed in records.js that morning).
const two = (n) => String(n).padStart(2, '0');
export const localDay = (when = new Date()) => { const d = new Date(when); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
/** The day n days later on the calendar. */
export const dayAfter = (when, n) => { const d = new Date(when); return localDay(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)); };
