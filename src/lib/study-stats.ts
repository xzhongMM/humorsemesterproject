import type { StudyCaptionDecision } from "@/lib/caption-votes";

export type StudyCaptionDecisionDetail = {
  captionId: string;
  content: string | null;
  decision: StudyCaptionDecision;
  imageSrc: string | null;
  mappingId: number;
};

export type StudyStats = {
  likedCount: number;
  viewedCount: number;
  medianVoteTimeMs: number | null;
  medianNavigationTimeMs: number | null;
  likedCaptions?: StudyCaptionDecisionDetail[];
  passedCaptions?: StudyCaptionDecisionDetail[];
  skippedCaptions?: StudyCaptionDecisionDetail[];
};

function isNonnegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isCaptionDecisionDetail(value: unknown): value is StudyCaptionDecisionDetail {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const detail = value as Record<string, unknown>;
  return (
    typeof detail.captionId === "string" &&
    (detail.content === null || typeof detail.content === "string") &&
    (detail.decision === "liked" || detail.decision === "passed" || detail.decision === "skipped") &&
    (detail.imageSrc === null || typeof detail.imageSrc === "string") &&
    isNonnegativeInteger(detail.mappingId) &&
    detail.mappingId > 0
  );
}

function isCaptionDecisionArray(
  value: unknown,
  decision: StudyCaptionDecision
): value is StudyCaptionDecisionDetail[] {
  return Array.isArray(value) &&
    value.every(
      (detail) =>
        isCaptionDecisionDetail(detail) &&
        detail.decision === decision
    );
}

export function parseStudyStats(value: unknown): StudyStats | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const stats = value as Record<string, unknown>;
  if (
    !isNonnegativeInteger(stats.likedCount) ||
    !isNonnegativeInteger(stats.viewedCount) ||
    stats.likedCount > stats.viewedCount ||
    (stats.medianVoteTimeMs !== null && !isNonnegativeInteger(stats.medianVoteTimeMs)) ||
    (stats.medianNavigationTimeMs !== null && !isNonnegativeInteger(stats.medianNavigationTimeMs))
  ) return null;

  const hasCaptionDetails =
    "likedCaptions" in stats || "passedCaptions" in stats || "skippedCaptions" in stats;
  const likedCaptions = stats.likedCaptions;
  const passedCaptions = stats.passedCaptions;
  const skippedCaptions = stats.skippedCaptions;
  let captionDetails: Pick<
    StudyStats,
    "likedCaptions" | "passedCaptions" | "skippedCaptions"
  > = {};
  if (hasCaptionDetails) {
    if (
      !isCaptionDecisionArray(likedCaptions, "liked") ||
      !isCaptionDecisionArray(passedCaptions, "passed") ||
      !isCaptionDecisionArray(skippedCaptions, "skipped")
    ) return null;
    captionDetails = { likedCaptions, passedCaptions, skippedCaptions };
  }

  return {
    likedCount: stats.likedCount,
    viewedCount: stats.viewedCount,
    medianVoteTimeMs: stats.medianVoteTimeMs,
    medianNavigationTimeMs: stats.medianNavigationTimeMs,
    ...captionDetails,
  };
}
