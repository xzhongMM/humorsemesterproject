import type { SupabaseClient, User } from "@supabase/supabase-js";

function metadataName(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

export async function populateMissingProfileName(supabase: SupabaseClient, user: User) {
  const metadata = user.user_metadata ?? {};
  const fullName = metadataName(metadata.full_name ?? metadata.name);
  const fullNameParts = fullName.split(/\s+/).filter(Boolean);
  const firstName = metadataName(metadata.given_name ?? metadata.first_name) || fullNameParts[0] || "";
  const lastName = metadataName(metadata.family_name ?? metadata.last_name) || fullNameParts.slice(1).join(" ");
  if (!firstName && !lastName) return;

  const { data: profile, error } = await supabase
    .from("profiles")
    .select("first_name, last_name")
    .eq("id", user.id)
    .maybeSingle();
  if (error || !profile) {
    console.error("[AccountSetup] load profile name failed", error ?? "Profile not found");
    return;
  }

  const update: Record<string, string> = {};
  if (!profile.first_name && firstName) update.first_name = firstName;
  if (!profile.last_name && lastName) update.last_name = lastName;
  if (!Object.keys(update).length) return;

  const { error: updateError } = await supabase
    .from("profiles")
    .update({ ...update, modified_by_user_id: user.id })
    .eq("id", user.id);
  if (updateError) {
    console.error("[AccountSetup] save profile name failed", updateError);
  }
}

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
