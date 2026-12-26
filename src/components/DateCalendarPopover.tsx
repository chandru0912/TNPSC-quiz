import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'framer-motion'
import { Calendar, ChevronLeft, ChevronRight } from 'lucide-react'
import './DateCalendarPopover.css'

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const POPOVER_WIDTH = 304
const ESTIMATED_HEIGHT = 372

const isSameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate()

type Position = { top: number; left: number; width: number }

interface DateCalendarPopoverProps {
  /** Controlled selected date in YYYY-MM-DD format. */
  value?: string
  /** Latest selectable date in YYYY-MM-DD format. */
  maxDate?: string
  /** Called with YYYY-MM-DD when a date is selected. */
  onSelect?: (date: string) => void
  /** Optional prefix shown before the selected date on the trigger. */
  triggerPrefix?: string
  /** Use a normal opaque calendar background instead of the glass effect. */
  solidBackground?: boolean
}

const parseDateValue = (value?: string) => {
  if (!value) return null
  const [year, month, day] = value.split('-').map(Number)
  if (!year || !month || !day) return null
  return new Date(year, month - 1, day)
}

const formatDateValue = (date: Date) => {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/**
 * Dashboard calendar popover. Without props it keeps the original dashboard
 * behaviour; Current Affairs passes a controlled value and selection callback
 * so the exact same calendar interface selects the archive date.
 */
const DateCalendarPopover = ({
  value,
  maxDate,
  onSelect,
  triggerPrefix,
  solidBackground = false,
}: DateCalendarPopoverProps = {}) => {
  const [today] = useState(() => new Date())
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const controlledDate = parseDateValue(value)
  const maximumDate = parseDateValue(maxDate)

  const [open, setOpen] = useState(false)
  const [selectedDate, setSelectedDate] = useState<Date>(controlledDate || today)
  const [viewDate, setViewDate] = useState(() => {
    const initial = controlledDate || today
    return new Date(initial.getFullYear(), initial.getMonth(), 1)
  })

  useEffect(() => {
    if (controlledDate) setSelectedDate(controlledDate)
    // controlledDate is derived from the value string on each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value])
  const [position, setPosition] = useState<Position>({
    top: 0,
    left: 0,
    width: POPOVER_WIDTH,
  })

  const year = viewDate.getFullYear()
  const month = viewDate.getMonth()

  // Native Date handles month lengths, leap years and year rollover
  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const firstWeekday = new Date(year, month, 1).getDay()

  const cells = useMemo(() => {
    const list: Array<number | null> = []
    for (let i = 0; i < firstWeekday; i += 1) list.push(null)
    for (let day = 1; day <= daysInMonth; day += 1) list.push(day)
    while (list.length % 7 !== 0) list.push(null)
    return list
  }, [firstWeekday, daysInMonth])

  const monthLabel = viewDate.toLocaleDateString('en-IN', {
    month: 'long',
    year: 'numeric',
  })

  /** Keep the popover anchored to the chip and inside the viewport */
  const placePopover = useCallback(() => {
    const trigger = triggerRef.current
    if (!trigger) return

    const rect = trigger.getBoundingClientRect()
    const width = Math.min(POPOVER_WIDTH, window.innerWidth - 24)

    let left = rect.right - width
    left = Math.max(12, Math.min(left, window.innerWidth - width - 12))

    let top = rect.bottom + 10
    if (top + ESTIMATED_HEIGHT > window.innerHeight - 12) {
      top = Math.max(12, rect.top - ESTIMATED_HEIGHT - 10)
    }

    setPosition({ top, left, width })
  }, [])

  useEffect(() => {
    if (!open) return

    placePopover()
    const onViewportChange = () => placePopover()
    window.addEventListener('resize', onViewportChange)
    window.addEventListener('scroll', onViewportChange, true)
    return () => {
      window.removeEventListener('resize', onViewportChange)
      window.removeEventListener('scroll', onViewportChange, true)
    }
  }, [open, placePopover])

  useEffect(() => {
    if (!open) return

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (
        popoverRef.current?.contains(target) ||
        triggerRef.current?.contains(target)
      ) {
        return
      }
      setOpen(false)
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false)
        triggerRef.current?.focus()
      }
    }

    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const toggleOpen = () => {
    if (!open) {
      // Always re-open on the selected date's month
      setViewDate(new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1))
    }
    setOpen((previous) => !previous)
  }

  const changeMonth = (offset: number) => {
    setViewDate(new Date(year, month + offset, 1))
  }

  const selectDay = (day: number) => {
    const nextDate = new Date(year, month, day)
    if (maximumDate && nextDate > maximumDate) return
    setSelectedDate(nextDate)
    if (onSelect) {
      onSelect(formatDateValue(nextDate))
      setOpen(false)
    }
  }

  const canGoNextMonth = !maximumDate ||
    year < maximumDate.getFullYear() ||
    (year === maximumDate.getFullYear() && month < maximumDate.getMonth())

  const chipDate = value ? selectedDate : today
  const chipLabel = chipDate.toLocaleDateString('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })

  return (
    <span className="dash-date-wrap">
      <button
        ref={triggerRef}
        type="button"
        className={`dash-chip dash-date-trigger${open ? ' is-open' : ''}`}
        onClick={toggleOpen}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Selected date ${chipLabel}. Open calendar`}
      >
        <Calendar size={16} />
        <span>{triggerPrefix ? `${triggerPrefix} ${chipLabel}` : chipLabel}</span>
      </button>

      {createPortal(
        <AnimatePresence>
          {open && (
            <motion.div
              ref={popoverRef}
              className={`date-pop${solidBackground ? ' date-pop--solid' : ''}`}
              style={{ top: position.top, left: position.left, width: position.width }}
              initial={{ opacity: 0, y: -8, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -6, scale: 0.98 }}
              transition={{ duration: 0.18, ease: 'easeOut' }}
              role="dialog"
              aria-modal="false"
              aria-label="Select a date"
            >
              <div className="date-pop-head">
                <button
                  type="button"
                  className="date-pop-nav"
                  onClick={() => changeMonth(-1)}
                  aria-label="Previous month"
                >
                  <ChevronLeft size={18} />
                </button>
                <span className="date-pop-title" aria-live="polite">
                  {monthLabel}
                </span>
                <button
                  type="button"
                  className="date-pop-nav"
                  onClick={() => changeMonth(1)}
                  disabled={!canGoNextMonth}
                  aria-label="Next month"
                >
                  <ChevronRight size={18} />
                </button>
              </div>

              <div className="date-pop-weekdays" aria-hidden="true">
                {WEEKDAYS.map((day) => (
                  <span key={day} className="date-pop-weekday">
                    {day}
                  </span>
                ))}
              </div>

              <div className="date-pop-grid" role="grid" aria-label={monthLabel}>
                {cells.map((day, index) => {
                  if (day === null) {
                    return (
                      <span
                        key={`empty-${index}`}
                        className="date-pop-empty"
                        aria-hidden="true"
                      />
                    )
                  }

                  const date = new Date(year, month, day)
                  const isSelected = isSameDay(date, selectedDate)
                  const isToday = isSameDay(date, today)
                  const isDisabled = Boolean(maximumDate && date > maximumDate)

                  return (
                    <button
                      key={day}
                      type="button"
                      className={[
                        'date-pop-day',
                        isSelected ? 'is-selected' : '',
                        isToday && !isSelected ? 'is-today' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      onClick={() => selectDay(day)}
                      disabled={isDisabled}
                      aria-pressed={isSelected}
                      aria-label={date.toLocaleDateString('en-IN', {
                        weekday: 'long',
                        day: 'numeric',
                        month: 'long',
                        year: 'numeric',
                      })}
                    >
                      {day}
                    </button>
                  )
                })}
              </div>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </span>
  )
}

export default DateCalendarPopover
