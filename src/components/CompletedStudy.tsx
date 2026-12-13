import Image from "next/image";
import Link from "next/link";
import type { StudyParticipation } from "@/lib/study-participation";
import { parseStudyStats } from "@/lib/study-stats";

export function CompletedStudy({ participation }: { participation: StudyParticipation }) {
  const stats = parseStudyStats(participation.completion_stats);
  const likedCaptions = stats?.likedCaptions ?? [];
  const passedCaptions = stats?.passedCaptions ?? [];
  const skippedCaptions = stats?.skippedCaptions ?? [];
  const hasDecisionDetails = Boolean(
    stats?.likedCaptions && stats.passedCaptions && stats.skippedCaptions
  );
  const percentage = (count: number) => stats && stats.viewedCount > 0
    ? `${Math.round(count / stats.viewedCount * 1000) / 10}%`
    : "0%";
  return (
    <div className="flex h-full min-h-0 w-full max-w-xl flex-1 self-stretch items-stretch sm:max-w-2xl">
      <div className="glass-panel flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden rounded-[28px] border border-[var(--panel-border)] bg-[var(--vote-panel-surface)] p-5 text-left text-[var(--foreground)] shadow-[var(--vote-panel-shadow)] sm:p-7">
        <div
          id="completion-stats-scroll-region"
          data-native-scroll-region="true"
          tabIndex={0}
          aria-label="Study stats"
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-1 pb-2 [-webkit-overflow-scrolling:touch] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
        >
          <p className="text-[11px] font-semibold uppercase tracking-[0.24em] text-[var(--soft)]">Study Completed</p>
          <h1 className="mt-3 text-3xl font-black uppercase tracking-[0.06em] text-[var(--foreground)] sm:text-4xl">Study Stats</h1>
          <p className="mt-3 text-sm leading-6 text-[var(--soft)] sm:text-base">Thank you for participating!</p>
          {stats ? (
            <>
              <div className="mt-6 grid gap-3 sm:grid-cols-2">
                <StatCard label="Median time before LOL" value={formatMilliseconds(stats.medianVoteTimeMs)} />
                <StatCard label="Median time before next caption" value={formatMilliseconds(stats.medianNavigationTimeMs)} />
                <StatCard label="LOL percentage" value={percentage(stats.likedCount)} />
                <StatCard
                  label="Nah percentage (including skipped)"
                  value={hasDecisionDetails
                    ? percentage(stats.passedCaptions!.length + stats.skippedCaptions!.length)
                    : "—"}
                />
                <StatCard label="LOL captions" value={stats.likedCount.toLocaleString("en-US")} />
                <StatCard label="Captions viewed" value={stats.viewedCount.toLocaleString("en-US")} />
                {hasDecisionDetails ? (
                  <StatCard
                    label="Nah captions (including skipped)"
                    value={(stats.passedCaptions!.length + stats.skippedCaptions!.length).toLocaleString("en-US")}
                  />
                ) : null}
              </div>
              {hasDecisionDetails ? (
                <div className="mt-6 space-y-3">
                  <h2 className="text-lg font-bold">Your caption choices</h2>
                  <DecisionDetails title="LOL" captions={likedCaptions} />
                  <DecisionDetails
                    title="Nah (including skipped)"
                    captions={[...passedCaptions, ...skippedCaptions]}
                  />
                </div>
              ) : (
                <p className="mt-6 text-sm text-[var(--muted)]">
                  Caption-by-caption choices aren&apos;t available for this completed study.
                </p>
              )}
            </>
          ) : (
            <p role="status" className="mt-6 text-sm text-[var(--muted)]">Stats weren&apos;t saved for this completed study.</p>
          )}
        </div>
        <div className="shrink-0 pt-4">
          <Link href="/" className="inline-flex w-full justify-center rounded-xl bg-[var(--accent)] px-5 py-3 text-sm font-semibold text-[var(--accent-contrast)]">
            Back to studies
          </Link>
        </div>
      </div>
    </div>
  );
}

function formatMilliseconds(milliseconds: number | null) {
  return milliseconds === null ? "—" : `${milliseconds.toLocaleString("en-US")} ms`;
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl border border-[var(--panel-border)] bg-[var(--surface-muted)] px-4 py-4 shadow-inner">
      <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--soft)]">{label}</p>
      <p className="mt-2 text-2xl font-bold leading-none text-[var(--foreground)] sm:text-[28px]">{value}</p>
    </div>
  );
}

function DecisionDetails({
  captions,
  title,
}: {
  captions: NonNullable<ReturnType<typeof parseStudyStats>>["likedCaptions"];
  title: string;
}) {
  const entries = captions ?? [];
  return (
    <details className="group rounded-2xl border border-[var(--panel-border)] bg-[var(--surface-muted)]">
      <summary className="cursor-pointer list-none px-4 py-3 font-semibold marker:hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]">
        <span className="flex items-center justify-between gap-3">
          <span>{title}</span>
          <span className="text-sm text-[var(--soft)]">
            {entries.length.toLocaleString("en-US")}
          </span>
        </span>
      </summary>
      {entries.length ? (
        <ul className="space-y-3 border-t border-[var(--panel-border)] p-3">
          {entries.map((caption) => (
            <li
              key={caption.mappingId}
              className="grid gap-3 rounded-xl border border-[var(--panel-border)] bg-[var(--vote-panel-surface)] p-3 sm:grid-cols-[minmax(0,1fr)_minmax(140px,220px)] sm:items-center"
            >
              <p className="whitespace-pre-wrap text-sm leading-6">
                {caption.content || "No caption text"}
              </p>
              {caption.imageSrc ? (
                <Image
                  src={caption.imageSrc}
                  alt="Caption related"
                  width={400}
                  height={300}
                  unoptimized
                  loading="lazy"
                  decoding="async"
                  className="h-auto max-h-48 w-full rounded-lg object-contain"
                />
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="border-t border-[var(--panel-border)] px-4 py-3 text-sm text-[var(--soft)]">
          No captions in this group.
        </p>
      )}
    </details>
  );
}
