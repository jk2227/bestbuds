export const MONTHS = Array.from({ length: 12 }, (_, i) =>
  new Date(2000, i, 1).toLocaleString(undefined, { month: 'long' }),
)

export const daysInMonth = (month) => new Date(2000, month, 0).getDate() // a leap year

export const formatBirthday = ({ month, day }) => `${MONTHS[month - 1]} ${day}`

// Whole days from today. February 29 falls on March 1 in other years.
export function daysUntil({ month, day }, now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  let next = new Date(today.getFullYear(), month - 1, day)
  if (next < today) next = new Date(today.getFullYear() + 1, month - 1, day)
  return Math.round((next - today) / 86_400_000) // rounded: some days have 23 or 25 hours
}
