/** Generate YYYY-MM-DD date string offset by -daysAgo from today */
export function getPastDateStr(daysAgo: number): string {
  const d = new Date()
  d.setDate(d.getDate() - daysAgo)
  return d.toISOString().slice(0, 10)
}

/** Return current system date (YYYY-MM-DD) and time (HH:mm) */
export function getCurrentDateTimeFormatted(): {
  dateStr: string
  timeStr: string
} {
  const now = new Date()
  const dateStr = now.toISOString().slice(0, 10)
  const hours = String(now.getHours()).padStart(2, "0")
  const minutes = String(now.getMinutes()).padStart(2, "0")
  return { dateStr, timeStr: `${hours}:${minutes}` }
}

/**
 * Get array of stay day objects for a patient with length of stay (default 10 days).
 * Sorted NEWEST FIRST (Day 10 TODAY at top, down to Day 1).
 */
export function getPatientStayDays(
  totalDays: number = 10,
): { dayNumber: number ;dateStr: string ;label: string ;isToday: boolean }[] {
  const days: {
    dayNumber: number
    dateStr: string
    label: string
    isToday: boolean
  }[] = []
  for (let i = 0; i < totalDays; i++) {
    const dayNumber = totalDays - i
    const dateStr = getPastDateStr(i)
    const dateObj = new Date(dateStr + "T00:00:00")
    const formattedDate = dateObj.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
    })
    const isToday = i === 0
    days.push({
      dayNumber,
      dateStr,
      label: `Day ${dayNumber} (${formattedDate})`,
      isToday,
    })
  }
  return days
}
