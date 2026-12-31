// Deterministic read-only data for visual tests, not a production auth or API test.
import {createServer} from 'node:http';
const date='2026-11-01T09:00:00.000Z';
const avatar='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" rx="48" fill="#e6dfda"/><circle cx="48" cy="35" r="16" fill="#716b67"/><path d="M20 82a28 28 0 0 1 56 0" fill="#716b67"/></svg>');
const session={id:'visual-session',title:'Visual review conversation',channel:'web',status:'active',spaceId:'work',messageCount:2,createdAt:date,updatedAt:date};
const model={id:'visual-model',name:'Ocean visual model',provider:'local',icon:'Sparkles'};
const project={id:'visual-project',name:'Visual review project',category:'Engineering',description:'A deterministic project for UI review.',createdAt:date,updatedAt:date,_count:{documents:0}};
const messages=[{id:'visual-user',role:'user',content:'Review the release checklist.',createdAt:date},{id:'visual-assistant',role:'assistant',content:'The release checklist is ready for review.',createdAt:date}];
const data=x=>({success:true,data:x});
const readOnly=new Map([
 ['/api/sessions',data([session])],
 ['/api/sessions/visual-session/messages',data(messages)],
 ['/api/sessions/visual-session/project-choices',data([project])],
 ['/api/chat/sessions/visual-session/pending-interaction',{interaction:null}],
 ['/api/chat/models',{models:[model]}],
 ['/api/knowledge-projects',data([project])],
 ['/api/knowledge-projects/visual-project',data(project)],
 ['/api/rag/documents',data([])],['/api/rag/stats',data({dataIndexedMb:0})],['/api/rag/search',data({status:'Success',results:[]})],
 ['/api/skills',data([])],['/api/skills/stats',data({total:0,newThisWeek:0})],
 ['/api/mcp-servers',{success:true,canWrite:true,data:[]}],
 ['/api/provider-configs',{success:true,canWrite:true,refreshError:null,data:['deepseek','anthropic','gemini','dashscope','openai','local'].map(providerId=>({providerId,source:'unconfigured',configured:false,enabled:true,baseUrl:null,model:null,effectiveBaseUrl:null,effectiveModel:null,hasApiKey:false,apiKeyHint:null,apiKeyError:null,updatedAt:null}))}],
 ['/api/spaces',data([{id:'work',name:'Work',type:'work',role:'owner'}])],
 ['/api/workspaces',data([])],
 ['/api/workspace-hosts',data([])],
 ['/api/life/memory-settings',data({memoryEnabled:true,memorySensitiveTopicsEnabled:false})],
 ['/api/life/memories',data([])],
 ['/api/user/node-status',{isOnline:false,info:{}}],
 ['/api/approvals/pending',[]],
 ['/api/audit',data([])],
 ['/api/auth/login-devices',{devices:[{id:'visual-device',userAgent:'Chrome/130 Linux',createdAt:date,lastActiveAt:date,location:null,current:true}]}],
 ['/api/permissions/settings',{mode:'auto',rules:[],allow:[],deny:[],ask:[],maxMcpOutputTokens:25000}],
 ['/api/permissions/mode',{mode:'auto'}],
 ['/api/work/overview',{projectCount:0,myTasks:0,openTasks:0}],
 ['/api/work/projects',data([])],
 ['/api/code/overview',data({repoCount:0,openDiffs:0,myPending:0})],
 ['/api/code/repositories',data([])],
 ['/api/code/terminals',data([])],
]);
const server=createServer((req,res)=>{
 const path=new URL(req.url,'http://127.0.0.1').pathname;
 const send=(status,value)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));};
 if(path==='/health')return send(200,{ready:true});
 // Match the real gateway's public, bare-array catalog response.
 if(req.method==='GET' && path==='/api/skills/catalog')return send(200,[]);
 const identity=(req.headers.authorization||'').replace(/^Bearer /i,'')||(/(?:^|;\s*)ocean_session=([^;]+)/.exec(req.headers.cookie||'')?.[1]||'');
 // A dedicated fixture identity simulates a transport failure, without affecting other visual profiles.
 if(identity==='visual-unavailable' && req.method==='GET' && path==='/api/user/profile')return req.socket.destroy();
 const match=/^visual-(en|zh)-(light|dark)$/.exec(identity);
 if(!match)return send(401,{error:'Visual fixture identity required'});
 if(req.method!=='GET')return send(405,{error:'Visual data is read-only'});
 if(path==='/api/user/profile')return send(200,{success:true,profile:{id:'visual-user',workId:'visual-user',name:'Visual Reviewer',email:'reviewer@example.invalid',department:'Engineering',avatar,preferences:{defaultModel:model.id,language:match[1],theme:match[2],customInstructions:''},credentials:[],stats:{sessionCount:1,messageCount:1,storageUsed:'0 MB'}}});
 if(readOnly.has(path))return send(200,readOnly.get(path));
 // Never return a fabricated successful response for unknown APIs.
 console.error('Unmapped visual API:',req.method,path);
 return send(501,{error:'Unmapped visual fixture API'});
});
server.listen(5193,'127.0.0.1');
