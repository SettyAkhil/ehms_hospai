import React, { useEffect, useMemo, useRef, useState } from "react"
import { Home, LayoutGrid, Lock, Search, X } from "lucide-react"

export interface MobileNavItem {
  key: string
  label: string
  Icon: React.ComponentType<{ className?: string; size?: number | string }>
  /** The user's role does not include this module: tapping opens the access-request screen. */
  locked?: boolean
  badge?: number
}

interface Props {
  /** Every module this user can see: the "More" sheet. */
  items: MobileNavItem[]
  /** The few most-used modules shown in the bottom bar (Home and More are added automatically). */
  quickItems: MobileNavItem[]
  activeKey: string
  homeKey: string
  onOpenModule: (key: string) => void
}

// Colourful emoji for every top-level module, each on its own soft tint.
const EMOJI: Record<string, { emoji: string; tint: string }> = {
  dashboard: { emoji: "🏠", tint: "#E0ECFF" },
  doctor_portal: { emoji: "🩺", tint: "#E0F2FE" },
  patients: { emoji: "🛎️", tint: "#FFF1D6" },
  outpatient: { emoji: "🏥", tint: "#E3F6EA" },
  clinical: { emoji: "📋", tint: "#EDE9FE" },
  emergency: { emoji: "🚑", tint: "#FFE1E1" },
  inpatient: { emoji: "🛏️", tint: "#E0F0FF" },
  icu: { emoji: "🫀", tint: "#FFE4EC" },
  laboratory: { emoji: "🧪", tint: "#E3F8F2" },
  radiology: { emoji: "🩻", tint: "#E8EAF6" },
  pharmacy: { emoji: "💊", tint: "#FFE8D9" },
  surgery: { emoji: "🔪", tint: "#FDE4EC" },
  billing: { emoji: "💳", tint: "#E6F4D9" },
  insurance: { emoji: "🛡️", tint: "#E1EEFF" },
  hrms: { emoji: "👥", tint: "#F3E8FF" },
  intelligence: { emoji: "🤖", tint: "#E9E5FF" },
  reports: { emoji: "📊", tint: "#FFF4CC" },
  admin: { emoji: "⚙️", tint: "#E9EDF3" },
}
const FALLBACK = { emoji: "📁", tint: "#E9EDF3" }

const BAR_TAB =
  "flex-1 min-w-0 flex flex-col items-center justify-center gap-1 min-h-[64px] text-[11px] font-medium cursor-pointer select-none"

/**
 * Phone navigation (< 768 px), laid out like a store app: a flat bottom bar with Home, the modules
 * you use most, and More. Search and alerts live in the top bar. "More" lists every module with emoji tiles.
 */
export default function MobileNav({ items, quickItems, activeKey, homeKey, onOpenModule }: Props) {
  const [moreOpen, setMoreOpen] = useState(false)
  const [filter, setFilter] = useState("")
  const sheetRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!moreOpen) return
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMoreOpen(false)
    window.addEventListener("keydown", onKey)
    sheetRef.current?.focus()
    return () => window.removeEventListener("keydown", onKey)
  }, [moreOpen])

  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return q ? items.filter((i) => i.label.toLowerCase().includes(q)) : items
  }, [items, filter])

  const open = (key: string) => {
    setMoreOpen(false)
    setFilter("")
    onOpenModule(key)
  }

  const bar: { id: string; label: string; Icon: MobileNavItem["Icon"]; active: boolean; badge?: number; onClick: () => void }[] = [
    { id: "home", label: "Home", Icon: Home, active: activeKey === homeKey, onClick: () => open(homeKey) },
    ...quickItems.map((q) => ({
      id: q.key,
      label: q.label,
      Icon: q.Icon,
      active: q.key === activeKey,
      badge: q.badge,
      onClick: () => open(q.key),
    })),
    { id: "more", label: "More", Icon: LayoutGrid, active: moreOpen, onClick: () => setMoreOpen(true) },
  ]

  return (
    <>
      <nav
        aria-label="Primary"
        className="relative z-40 flex flex-shrink-0 bg-white border-t border-[#E2E6EE] shadow-[0_-2px_10px_rgba(15,22,36,0.05)]"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        {bar.map(({ id, label, Icon, active, badge, onClick }) => (
          <button
            key={id}
            type="button"
            onClick={onClick}
            aria-current={active && id !== "more" ? "page" : undefined}
            aria-label={badge ? `${label}, ${badge} new` : label}
            className={`${BAR_TAB} ${active ? "text-[#0F1624]" : "text-[#6B7280]"}`}
          >
            <span
              className={`relative h-8 w-14 rounded-full flex items-center justify-center transition-colors ${
                active ? "bg-[#E8EBF0]" : ""
              }`}
            >
              <Icon size={22} aria-hidden="true" />
              {!!badge && badge > 0 && (
                <span className="absolute -top-0.5 right-2 min-w-[16px] h-4 px-1 rounded-full bg-[#EF4444] text-white text-[10px] leading-4 font-bold text-center">
                  {badge > 9 ? "9+" : badge}
                </span>
              )}
            </span>
            <span className={`truncate max-w-full px-1 ${active ? "font-bold" : ""}`}>{label}</span>
          </button>
        ))}
      </nav>

      {moreOpen && (
        <div className="fixed inset-0 z-[60] bg-slate-950/45 hosp-fade-in" onClick={() => setMoreOpen(false)}>
          <div
            ref={sheetRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label="All modules"
            onClick={(e) => e.stopPropagation()}
            className="hosp-sheet-up absolute bottom-0 inset-x-0 max-h-[88dvh] overflow-y-auto overscroll-contain bg-[#F4F6FA] rounded-t-[28px] shadow-2xl outline-none"
            style={{ paddingBottom: "calc(16px + env(safe-area-inset-bottom))" }}
          >
            <div className="sticky top-0 z-10 bg-[#F4F6FA] pt-2.5 pb-3 px-5">
              <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-[#CBD2DE]" aria-hidden="true" />
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-[22px] font-bold text-[#0F1624] leading-tight">All modules</h2>
                <button
                  type="button"
                  onClick={() => setMoreOpen(false)}
                  aria-label="Close"
                  className="w-10 h-10 rounded-full bg-white shadow-sm flex items-center justify-center cursor-pointer"
                >
                  <X size={18} />
                </button>
              </div>
              <div className="relative">
                <Search size={17} className="absolute left-4 top-1/2 -translate-y-1/2 text-[#6B7280]" aria-hidden="true" />
                <input
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder="Find a module"
                  aria-label="Find a module"
                  className="w-full h-12 pl-11 pr-4 rounded-full bg-white shadow-sm text-[16px] outline-none border border-transparent focus:border-[#0F1624]"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3 px-5 pt-1 pb-2">
              {visible.map(({ key, label, locked, badge }) => {
                const active = key === activeKey
                const { emoji, tint } = EMOJI[key] || FALLBACK
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => open(key)}
                    className={`relative min-h-[108px] rounded-3xl bg-white flex flex-col items-center justify-center gap-2 px-1.5 py-3 text-[12px] font-semibold text-[#0F1624] text-center cursor-pointer transition-transform active:scale-95 shadow-[0_2px_8px_rgba(15,22,36,0.06)] ${
                      active ? "ring-2 ring-[#0F1624]" : ""
                    } ${locked ? "opacity-60" : ""}`}
                  >
                    <span
                      className="w-12 h-12 rounded-2xl flex items-center justify-center text-[26px] leading-none"
                      style={{ background: tint }}
                      aria-hidden="true"
                    >
                      {emoji}
                    </span>
                    <span className="leading-tight">{label}</span>
                    {locked && <Lock size={13} className="absolute top-3 right-3 text-[#6B7280]" aria-label="Access needed" />}
                    {!!badge && badge > 0 && (
                      <span className="absolute top-2.5 left-3 min-w-[18px] h-[18px] px-1 rounded-full bg-[#EF4444] text-white text-[10px] leading-[18px] font-bold">
                        {badge > 99 ? "99+" : badge}
                      </span>
                    )}
                  </button>
                )
              })}
              {visible.length === 0 && <p className="col-span-3 py-10 text-center text-[13px] text-[#6B7280]">No module matches.</p>}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
