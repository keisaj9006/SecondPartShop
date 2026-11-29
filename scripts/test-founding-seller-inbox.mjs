import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const source = fs.readFileSync("src/lib/founding-seller-inbox.ts", "utf8");
const js = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS}}).outputText;

for (const [title, role, verified, members, expected] of [
 ["administrator keeps user-scoped access", "admin", true, "", "ordinary"],
 ["confirmed, assigned team member", "buyer", true, "other,member", "scoped"],
 ["unassigned seller", "seller", true, "other", "denied"],
 ["pending verification", "buyer", false, "member", "denied"],
 ["missing profile", null, true, "member", "denied"],
 ["empty configuration", "buyer", true, "", "denied"]
]) test(title, async () => {
 const result = {};
 const dependencies = {
  "server-only": {},
  "next/navigation": {redirect() {throw new Error("denied");}},
  "@/lib/auth": {
   requireUser: async () => ({id:"member", email_confirmed_at:verified ? "confirmed" : null}),
   getCurrentProfile: async () => role ? {role} : null,
  },
  "@/lib/supabase/admin": {createSupabaseAdminClient: () => "scoped"},
  "@/lib/supabase/server": {createSupabaseServerClient: async () => "ordinary"},
 };
 vm.runInNewContext(js, {exports:result, process:{env:{FOUNDING_SELLER_INBOX_USER_IDS:members}}, require(name){return dependencies[name];}});
 if (expected === "denied") await assert.rejects(result.openFoundingSellerInbox(), /denied/);
 else assert.equal((await result.openFoundingSellerInbox()).client, expected);
});
