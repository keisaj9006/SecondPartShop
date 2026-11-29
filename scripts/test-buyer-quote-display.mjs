import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import vm from "node:vm";
import ts from "typescript";

const moduleFrom=(path,dependencies)=>{
 const source=readFileSync(path,"utf8");
 const {outputText}=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
 const exports={};
 vm.runInNewContext(outputText,{exports,require:key=>{
  assert.ok(key in dependencies,"Unexpected module "+key);
  return dependencies[key];
 }});
 return exports;
};

const {getBuyerQuotes}=moduleFrom("src/lib/data/buyer-quotes.ts",{"server-only":{}});
test("catalogue hydration batches distinct IDs and suppresses unavailable and failed quotes",async()=>{
 const calls=[];
 const ids=Array.from({length:101},(_,i)=>"id-"+i);
 const client={async rpc(name,args){
  assert.equal(name,"quote_listing_prices");
  calls.push(args);
  if(calls.length>1)return {data:null,error:{message:"Unavailable"}};
  const row={quantity:2,subtotal_pence:10000,buyer_service_fee_pence:490,shipping_pence:500,total_pence:10990};
  return {error:null,data:[{part_id:"id-0",available:true,...row},{part_id:"id-1",available:false,...row}]};
 }};
 const result=await getBuyerQuotes(client,[...ids,"id-0"],2,"shipping");
 assert.deepEqual(calls.map(call=>call.p_part_ids.length),[100,1]);
 for(const call of calls){assert.equal(call.p_quantity,2);assert.equal(call.p_delivery_method,"shipping");}
 assert.equal(result.size,1);
 assert.deepEqual({...result.get("id-0")},{subtotalPence:10000,buyerServiceFeePence:490,shippingPence:500,totalPence:10990});
});

const application="11111111-1111-4111-8111-111111111111";
const seller="22222222-2222-4222-8222-222222222222";
const other="33333333-3333-4333-8333-333333333333";
function adminActions({authorised=true,linkedSeller=seller}={}){
 const calls=[];
 const db={rpc:async(name,args)=>{
  calls.push({name,args});
  return name==="admin_founding_seller_pilot_status"?{data:[{seller_id:linkedSeller}],error:null}:{error:null};
 }};
 const {manageFoundingSellerPilot}=moduleFrom("src/app/admin/founding-sellers/actions.ts",{
  "next/cache":{revalidatePath(){}},
  "@/lib/auth":{requireAdmin:async()=>{if(!authorised)throw Error("Admin required");}},
  "@/lib/supabase/server":{createSupabaseServerClient:async()=>db},
  "@/lib/identifiers":{isUuid:value=>[application,seller,other].includes(value)},
 });
 return {calls,submit:async(operation,decision)=>{
  const form=new FormData();
  for(const [key,value] of Object.entries({applicationId:application,sellerId:seller,operation,decision:decision??""}))form.set(key,value);
  return manageFoundingSellerPilot({status:"idle"},form);
 }};
}

test("pilot admission requires an administrator and delegates application and business identity to the enrolment RPC",async()=>{
 const unauthorised=adminActions({authorised:false});
 await assert.rejects(unauthorised.submit("enrol"),/Admin required/);
 assert.equal(unauthorised.calls.length,0);
 const admin=adminActions();
 assert.equal((await admin.submit("enrol")).status,"success");
 assert.equal(admin.calls[0].name,"admin_enrol_founding_seller");
 assert.deepEqual({...admin.calls[0].args},{p_application_id:application,p_seller_id:seller});
});

test("a continuation decision cannot be recorded against a different application's business",async()=>{
 const wrong=adminActions({linkedSeller:other});
 assert.equal((await wrong.submit("decision","continue")).status,"error");
 assert.equal(wrong.calls.length,1);
 const valid=adminActions();
 assert.equal((await valid.submit("decision","pause")).status,"success");
 assert.deepEqual({...valid.calls[1].args},{p_seller_id:seller,p_decision:"pause"});
});
