"use server";

import { revalidatePath } from "next/cache";
import { resolveCaptionImageUrl } from "@/lib/caption-images";
import { createClient } from "@/lib/supabase/server";
import type { StudyParticipation } from "@/lib/study-participation";
import {
  parseStudyStats,
  type StudyCaptionDecisionDetail,
  type StudyStats,
} from "@/lib/study-stats";

export type StudyParticipationResult =
  | { success: true; participation: StudyParticipation }
  | { success: false; error: string };

type CompletionMappingRow = {
  id: number;
  caption_id: string;
  captions: {
    content: string | null;
    id: string;
    images: { url: string | null } | { url: string | null }[] | null;
  } | {
    content: string | null;
    id: string;
    images: { url: string | null } | { url: string | null }[] | null;
  }[] | null;
};

async function loadCaptionDecisionDetails(
  supabase: Awaited<ReturnType<typeof createClient>>,
  profileId: string,
  studyId: number
): Promise<
  | {
      details: {
        likedCaptions: StudyCaptionDecisionDetail[];
        passedCaptions: StudyCaptionDecisionDetail[];
        skippedCaptions: StudyCaptionDecisionDetail[];
      };
      error: null;
    }
  | { details: null; error: string }
> {
  const mappings: CompletionMappingRow[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase
      .from("study_caption_mappings")
      .select("id, caption_id, captions!inner(id, content, images(url))")
      .eq("study_id", studyId)
      .order("id", { ascending: true })
      .range(offset, offset + 999);

    if (error) {
      console.error("[endStudy] load study captions failed", error);
      return {
        details: null,
        error: "We couldn't load the study captions for your summary. Please try again.",
      };
    }

    const rows = (data ?? []) as CompletionMappingRow[];
    mappings.push(...rows);
    if (rows.length < 1000) break;
  }

  const decisions = new Map<number, "liked" | "passed" | "skipped">();
  const mappingIds = mappings.map((mapping) => mapping.id);
  for (let offset = 0; offset < mappingIds.length; offset += 500) {
    const batch = mappingIds.slice(offset, offset + 500);
    const { data, error } = await supabase
      .from("study_caption_decisions")
      .select("study_caption_mapping_id, decision")
      .eq("profile_id", profileId)
      .in("study_caption_mapping_id", batch);

    if (error) {
      console.error("[endStudy] load caption decisions failed", error);
      return {
        details: null,
        error: "We couldn't load your caption choices for the summary. Please try again.",
      };
    }

    for (const row of data ?? []) {
      decisions.set(row.study_caption_mapping_id, row.decision);
    }
  }

  const likedCaptionIds = new Set<string>();
  const captionIds = [...new Set(mappings.map((mapping) => mapping.caption_id))];
  for (let offset = 0; offset < captionIds.length; offset += 500) {
    const batch = captionIds.slice(offset, offset + 500);
    const { data, error } = await supabase
      .from("caption_votes")
      .select("caption_id")
      .eq("profile_id", profileId)
      .eq("is_from_study", true)
      .gt("vote_value", 0)
      .in("caption_id", batch);

    if (error) {
      console.error("[endStudy] load legacy liked captions failed", error);
      return {
        details: null,
        error: "We couldn't load your previous likes for the summary. Please try again.",
      };
    }
    for (const row of data ?? []) likedCaptionIds.add(row.caption_id);
  }

  const details = {
    likedCaptions: [] as StudyCaptionDecisionDetail[],
    passedCaptions: [] as StudyCaptionDecisionDetail[],
    skippedCaptions: [] as StudyCaptionDecisionDetail[],
  };

  for (const mapping of mappings) {
    const caption = Array.isArray(mapping.captions)
      ? mapping.captions[0]
      : mapping.captions;
    if (!caption) continue;

    const decision =
      decisions.get(mapping.id) ??
      (likedCaptionIds.has(mapping.caption_id) ? "liked" : null);
    if (!decision) continue;

    const imageRelation = Array.isArray(caption.images)
      ? caption.images[0]
      : caption.images;
    const detail: StudyCaptionDecisionDetail = {
      captionId: caption.id,
      content: caption.content,
      decision,
      imageSrc: resolveCaptionImageUrl(imageRelation?.url),
      mappingId: mapping.id,
    };

    if (decision === "liked") details.likedCaptions.push(detail);
    else if (decision === "passed") details.passedCaptions.push(detail);
    else details.skippedCaptions.push(detail);
  }

  return { details, error: null };
}

const CAPTION_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function recordParticipation(
  studyId: number,
  action: "start_study" | "end_study",
  stats?: StudyStats
): Promise<StudyParticipationResult> {
  if (!Number.isSafeInteger(studyId) || studyId <= 0) {
    return { success: false, error: "Invalid study." };
  }

  const supabase = await createClient({ allowCookieWrite: true });
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { success: false, error: "Please sign in to continue." };

  let completionStats = stats;
  if (action === "end_study" && stats) {
    const { details, error } = await loadCaptionDecisionDetails(
      supabase,
      user.id,
      studyId
    );
    if (!details) return { success: false, error };

    completionStats = {
      ...stats,
      ...details,
      likedCount: details.likedCaptions.length,
      viewedCount: Math.max(
        stats.viewedCount,
        details.likedCaptions.length +
          details.passedCaptions.length +
          details.skippedCaptions.length
      ),
    };
  }

  // SECURITY INVOKER functions use this user's JWT and RLS. The database owns
  // the timestamps and preserves them across duplicate/concurrent requests.
  const args = completionStats
    ? { p_study_id: studyId, p_completion_stats: completionStats }
    : { p_study_id: studyId };
  const { data, error } = await supabase.rpc(action, args).single();
  if (error || !data) {
    console.error(`[${action}] record participation failed`, error);
    return {
      success: false,
      error: action === "start_study"
        ? "We couldn't start this study. Please try again; it may no longer be active."
        : "We couldn't end this study. Please try again.",
    };
  }

  revalidatePath("/");
  return { success: true, participation: data as StudyParticipation };
}

export async function startStudy(
  studyId: number,
  captionOrder: string[]
): Promise<StudyParticipationResult> {
  if (
    !Array.isArray(captionOrder) ||
    captionOrder.length === 0 ||
    captionOrder.some((captionId) => !CAPTION_ID_PATTERN.test(captionId)) ||
    new Set(captionOrder).size !== captionOrder.length
  ) {
    return { success: false, error: "Could not save this study's caption order." };
  }

  if (!Number.isSafeInteger(studyId) || studyId <= 0) {
    return { success: false, error: "Invalid study." };
  }

  const supabase = await createClient({ allowCookieWrite: true });
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false, error: "Please sign in to continue." };

  const { data, error } = await supabase
    .rpc("start_study_with_order", {
      p_caption_order: captionOrder,
      p_study_id: studyId,
    })
    .single();

  if (error || !data) {
    console.error("[start_study_with_order] record participation failed", error);
    return {
      success: false,
      error: "We couldn't start this study. Please try again; it may no longer be active.",
    };
  }

  revalidatePath("/");
  return { success: true, participation: data as StudyParticipation };
}

export async function saveStudyProgress(
  studyId: number,
  captionIndex: number
): Promise<{ success: true } | { success: false; error: string }> {
  if (
    !Number.isSafeInteger(studyId) ||
    studyId <= 0 ||
    !Number.isSafeInteger(captionIndex) ||
    captionIndex < 0
  ) {
    return { success: false, error: "Invalid study progress." };
  }

  const supabase = await createClient({ allowCookieWrite: true });
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false, error: "Please sign in to continue." };

  const { data, error } = await supabase
    .rpc("save_study_progress", {
      p_caption_index: captionIndex,
      p_study_id: studyId,
    })
    .single();

  if (error || !data) {
    console.error("[save_study_progress] save progress failed", error);
    return {
      success: false,
      error: "We couldn't save your latest study progress. Please try again.",
    };
  }

  return { success: true };
}

export async function endStudy(studyId: number, stats: StudyStats): Promise<StudyParticipationResult> {
  const validatedStats = parseStudyStats(stats);
  if (!validatedStats) return { success: false, error: "We couldn't save your study stats. Please refresh and try again." };
  return recordParticipation(studyId, "end_study", validatedStats);
}
