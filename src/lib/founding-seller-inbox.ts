import "server-only";
import { redirect } from "next/navigation";
import { getCurrentProfile, requireUser } from "@/lib/auth";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { RuntimeUserDatabase } from "@/lib/supabase/runtime-user.types";

// Configure with verified account UUIDs. Email addresses are editable.
export async function openFoundingSellerInbox() {
 const user = await requireUser("/admin/founding-sellers");
 const profile = await getCurrentProfile();
 const isAdmin = profile?.role === "admin";
 if (isAdmin) return { isAdmin, client: await createSupabaseServerClient() };

 const members = (process.env.FOUNDING_SELLER_INBOX_USER_IDS ?? "")
  .split(",").map(id => id.trim()).filter(Boolean);
 if (!profile || !user.email_confirmed_at || !members.includes(user.id)) {
  redirect("/account?error=founding-seller-inbox-access-required");
 }

 return { isAdmin, client: createSupabaseAdminClient<RuntimeUserDatabase>() };
}
