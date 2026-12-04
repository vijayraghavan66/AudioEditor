import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {tools,runTool} from './control.mjs';

const supported=new Set(['2024-11-05','2025-03-26','2025-06-18','2025-11-25']);
let initialized=false, ready=false;
async function write(value){if(!process.stdout.write(JSON.stringify(value)+'\n'))await once(process.stdout,'drain');}
function error(id,code,message){return write({jsonrpc:'2.0',id,error:{code,message}});}
for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
 let req;
 try{req=JSON.parse(line);}catch{await error(null,-32700,'Parse error');continue;}
 if(!req||Array.isArray(req)||req.jsonrpc!=='2.0'||typeof req.method!=='string'||(Object.hasOwn(req,'id')&&!['string','number'].includes(typeof req.id))){await error(null,-32600,'Invalid request');continue;}
 const {id,method,params}=req;
 if(id===undefined){if(initialized&&method==='notifications/initialized')ready=true;continue;}
 let result;
 if(method==='ping')result={};
 else if(method==='initialize'){
  if(initialized||typeof params?.protocolVersion!=='string'){await error(id,-32602,'Expected initialize with a protocol version');continue;}
  initialized=true;result={protocolVersion:supported.has(params.protocolVersion)?params.protocolVersion:'2025-11-25',capabilities:{tools:{}},serverInfo:{name:'cinescore-studio',version:'1.0.0'},instructions:'Read get_project before editing. Apply edits at the exact revision; the human can inspect commits in Activity.'};
 }else if(!ready){await error(id,-32002,'Initialize the MCP session first');continue;}
 else if(method==='tools/list')result={tools};
 else if(method==='tools/call'){
  try{const data=await runTool(params?.name,params?.arguments,'model');result={content:[{type:'text',text:JSON.stringify(data)}]};}
  catch(e){result={isError:true,content:[{type:'text',text:e.message}]};}
 }else{await error(id,-32601,'Method not found');continue;}
 await write({jsonrpc:'2.0',id,result});
}
