import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {readFileSync} from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const source=readFileSync("src/components/admin-case-resolution.tsx","utf8");
const output=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const jsx=(type,props)=>({type,props});

test("a lost resolution reuses its refund ID across remounts and changed balance, then a new refund gets a new ID",async()=>{
 const entries=new Map();
 const ids=[];
 const snapshots=[];
 let success=false;
 let submit;
 const action=async(_previous,form)=>{
  ids.push(form.get("pilotRefundRequestId"));
  snapshots.push(form.get("pilotRefundExpectedPence"));
  return {status:success?"success":"error"};
 };
 const returnless=()=>{};
 const authorise=()=>{};
 const api={};
 const storage={getItem:key=>entries.get(key)??null,setItem:(key,value)=>entries.set(key,value),removeItem:key=>entries.delete(key)};
 vm.runInNewContext(output,{
  exports:api,crypto:{randomUUID},window:{sessionStorage:storage},
  require:name=>({
   react:{useSyncExternalStore:(_,get)=>get(),useActionState:fn=>{submit=fn;return [{},fn,false];},useRef:current=>({current}),useState:initial=>[initial,()=>{}]},
   "react/jsx-runtime":{jsx,jsxs:jsx},"lucide-react":{},
   "@/app/admin/commerce/actions":{approveFullRefund:action,approveReturnlessRefund:returnless,authorizeReturn:authorise}
  })[name],
 });
 const render=async(refundedPence,amount,status="returned")=>{
  const tree=api.AdminCaseResolution({item:{id:"controlled-case",caseType:"return",returnReceivedAt:"2026-11-29T08:00:00Z",status},order:{buyer_service_fee_pence:990,total_pence:31990,refunded_pence:refundedPence}});
  const form=tree.props.children.find(node=>node?.props?.action===action);
  assert.ok(form,"A received physical return must keep the normal refund action, including while a retry is awaiting reconciliation");
  assert.equal(form.props.notesRequired,undefined);
  assert.ok(!tree.props.children.some(node=>node?.props?.action===returnless||node?.props?.action===authorise));
  const rendered=form.type(form.props);
  if(status==="under_review"&&refundedPence===0){
   assert.equal(form.props.button,"Continue refund");
   const inputs=new Map();
   function visit(value){
    if(Array.isArray(value)){value.forEach(visit);return;}
    if(!value?.props)return;
    if(value.type==="input")inputs.set(value.props.name,value.props.value);
    visit(value.props.children);
   }
   visit(rendered);
   assert.equal(inputs.get("pilotRefundPartsGbp"),"50.00");
   assert.equal(inputs.get("pilotRefundShippingGbp"),"");
  }
  const payload=new FormData();
  payload.set("pilotRefundPartsGbp",amount);
  payload.set("pilotRefundShippingGbp","");
  await submit({status:"idle"},payload);
 };
 await render(0,"50.00");
 success=true;
 await render(0,"50","under_review");
 assert.match(ids[0],/^[0-9a-f-]{36}$/);
 assert.equal(ids[1],ids[0]);
 await render(5165,"50.00","under_review");
 assert.notEqual(ids[2],ids[0]);
 assert.deepEqual(snapshots,["0","0","5165"]);
});
