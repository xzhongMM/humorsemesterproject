import type { SupabaseClient } from "@supabase/supabase-js";

export async function beginAccountSetup(supabase: SupabaseClient, profileId: string) {
  const { data: profile, error } = await supabase
    .from("profiles")
    .select("account_setup_completed")
    .eq("id", profileId)
    .maybeSingle();

  if (error || !profile) {
    console.error("[AccountSetup] load completion status failed", error ?? "Profile not found");
    return { isFirstLogin: true, error: error ?? new Error("Profile not found") };
  }

  if (profile.account_setup_completed) {
    return { isFirstLogin: false, error: null };
  }

  const { data: updatedProfile, error: updateError } = await supabase
    .from("profiles")
    .update({
      account_setup_completed: true,
      modified_by_user_id: profileId,
    })
    .eq("id", profileId)
    .eq("account_setup_completed", false)
    .select("id")
    .maybeSingle();

  if (updateError || !updatedProfile) {
    console.error("[AccountSetup] save completion status failed", updateError ?? "Profile was not updated");
    return { isFirstLogin: true, error: updateError ?? new Error("Profile was not updated") };
  }

  return { isFirstLogin: true, error: null };
}

export async function markAccountSetupComplete(supabase: SupabaseClient, profileId: string) {
  const { error } = await supabase
    .from("profiles")
    .update({
      account_setup_completed: true,
      modified_by_user_id: profileId,
    })
    .eq("id", profileId)
    .eq("account_setup_completed", false);

  if (error) {
    console.error("[AccountSetup] complete setup failed", error);
  }

  return { error };
}
