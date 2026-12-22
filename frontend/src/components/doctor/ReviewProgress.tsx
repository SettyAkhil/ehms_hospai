import type { ReviewStage } from "../../services/smartrx"

const MARK: Record<ReviewStage["state"], { icon: string; word: string; cls: string }> = {
  running: { icon: "◔", word: "in progress", cls: "text-[#5B21B6]" },
  done: { icon: "✓", word: "done", cls: "text-[#166534]" },
  skipped: { icon: "–", word: "skipped", cls: "text-[#64748B]" },
  failed: { icon: "✕", word: "did not complete", cls: "text-[#B91C1C]" },
}

/** What the server is really doing, as it does it. Nothing here is a timer: each line comes from a stage the review reported. */
export default function ReviewProgress({ stages }: { stages: ReviewStage[] }) {
  return (
    <div role="status" aria-live="polite" className="rounded-lg border border-[#DDD6FE] bg-white px-3 py-2" data-testid="review-progress">
      <p className="text-[12px] font-bold text-[#5B21B6]">Review in progress</p>
      {stages.length === 0 ? (
        <p className="text-[12px] text-[#64748B]">Waiting for the server to start…</p>
      ) : (
        <ul className="mt-1 space-y-0.5">
          {stages.map((s) => {
            const m = MARK[s.state] ?? MARK.running
            return (
              <li key={s.key} className="flex flex-wrap items-baseline gap-1.5 text-[12px]">
                <span aria-hidden className={`w-4 text-center font-bold ${m.cls}`}>{m.icon}</span>
                <span className="text-[#0F172A]">{s.label}</span>
                <span className={`text-[11px] font-semibold ${m.cls}`}>{m.word}</span>
                {s.detail && <span className="text-[11px] text-[#64748B]">· {s.detail}</span>}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
