"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { ActionState } from "@/lib/types";
import { isUuid } from "@/lib/identifiers";

const statuses=new Set(["new","contacted","qualified","invited","onboarding","activated","rejected"]);

export async function updateFoundingSellerApplication(formData:FormData){
 await requireAdmin("/admin/founding-sellers");
 const id=String(formData.get("id")??"");
 const status=String(formData.get("status")??"");
 const adminNote=String(formData.get("adminNote")??"").trim().slice(0,2000);
 if(!isUuid(id)||!statuses.has(status))return;
 const supabase=await createSupabaseServerClient();
 const {error}=await supabase.from("founding_seller_applications")
  .update({status,admin_note:adminNote||null})
  .eq("id",id);
 if(error)throw error;
 revalidatePath("/admin/founding-sellers");
}

export async function manageFoundingSellerPilot(_previous:ActionState,form:FormData):Promise<ActionState>{
 await requireAdmin("/admin/founding-sellers");
 const applicationId=String(form.get("applicationId")??"");
 const sellerId=String(form.get("sellerId")??"").trim();
 const operation=form.get("operation");
 if(!isUuid(applicationId)||!isUuid(sellerId))return {status:"error",message:"Enter the verified business’s seller ID."};
 const db=await createSupabaseServerClient();
 if(operation==="enrol"){
  const {error}=await db.rpc("admin_enrol_founding_seller",{p_application_id:applicationId,p_seller_id:sellerId});
  if(error)return {status:"error",message:"Enrolment was not confirmed. Check the application stage, verified owner email, publication history and existing enrolment."};
 }else{
  const decision=form.get("decision");
  if(operation!=="decision"||(decision!=="continue"&&decision!=="pause"))return {status:"error",message:"Choose the decision confirmed by the partner."};
  const {data,error}=await db.rpc("admin_founding_seller_pilot_status",{p_application_ids:[applicationId]});
  if(error||data?.[0]?.seller_id!==sellerId)return {status:"error",message:"The enrolled business could not be verified for this application."};
  const recorded=await db.rpc("admin_record_founding_seller_decision",{p_seller_id:sellerId,p_decision:decision});
  if(recorded.error)return {status:"error",message:"The partner’s decision could not be saved."};
 }
 revalidatePath("/admin/founding-sellers");
 return {status:"success",message:operation==="enrol"?"Business enrolled.":"Partner decision saved."};
}
