import {mkdir,writeFile} from "node:fs/promises";
import path from "node:path";

export async function prepareAndroidConnectionPage(config){
 const origin=new URL(config.server.url).origin.replaceAll("&","&amp;").replaceAll('"',"&quot;");
 config.server.errorPath="connection-error.html";
 const html=`<!doctype html>
<html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><title>Unable to open page · SecondPart</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#fbfcfa;color:#173c31;font:1rem/1.5 system-ui,sans-serif}
main{max-width:32rem;margin:12vh auto;padding:1.5rem}h1{font-size:1.8rem;line-height:1.2}
a{display:block;width:fit-content;margin:1rem 0;padding:.75rem 1rem;border-radius:.6rem;color:inherit;font-weight:700}
a:first-of-type{background:#173c31;color:#fff}
</style></head><body><main><strong>SecondPart</strong><h1>We couldn’t open this page</h1>
<p>Check your internet connection, then open the marketplace again.</p>
<p>If you were paying for a part, check your purchases for the order status.</p>
<a href="${origin}/">Open marketplace</a><a href="${origin}/account/orders">View purchases</a>
</main></body></html>\n`;
 await mkdir(config.webDir,{recursive:true});
 await writeFile(path.join(config.webDir,config.server.errorPath),html,"utf8");
}
