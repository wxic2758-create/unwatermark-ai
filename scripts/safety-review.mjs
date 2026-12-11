#!/usr/bin/env node
// Operator-ONLY CLI. Uses the operator's existing Wrangler / Cloudflare D1
// authorization. No public admin endpoint, API keys, or image downloads.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { REVIEW_ACTIONS, REVIEW_REASONS, isCaseId, isJobReference } from '../backend/safety-review.mjs';
import { readFileSync } from 'node:fs';

const cwd=fileURLToPath(new URL('../',import.meta.url));
const args=process.argv.slice(2);
const cmd=args.shift();
const get=(key)=>{
  const i=args.indexOf(key); if(i<0)return undefined;
  const val=args[i+1]; if(!val||val.startsWith('--'))throw Error(`Missing ${key} value`);
  return val;
};
const env=get('--env');
const remote=args.includes('--remote');
const apply=args.includes('--apply');
const operator=get('--operator');
const job=get('--job') || null;
const id=get('--case');
const kind=get('--kind');
const action=get('--action');
const reason=get('--reason');
const quote=(v)=>v===null?'NULL':"'"+String(v).replaceAll("'","''")+"'";
const requireValue=(condition,msg)=>{if(!condition)throw Error(msg)};
const db=env==='production'?'unwatermark-ai-production':'unwatermark-ai-preview';
const sqlFile=fileURLToPath(new URL('../migrations/0007_safety_review.sql',import.meta.url));
function query(sql,{file=false}={}){
  const argv=['--no-install','wrangler','d1','execute',db,'--env',env,remote?'--remote':'--local','--json',...(file?['--file',sqlFile]:['--command',sql])];
  const r=spawnSync('npx',argv,{cwd,encoding:'utf8',env:{...process.env,WRANGLER_SEND_METRICS:'false'},maxBuffer:4*1024*1024});
  if(r.status!==0){throw Error('D1 operation failed. Check Wrangler authorization and the selected environment. No decision was acknowledged.');}
  const response=JSON.parse(r.stdout);
  if(!Array.isArray(response)||response.some(x=>!x.success))throw Error('D1 operation failed.');
  return response.flatMap(x=>x.results??[]);
}
function help(){
  console.log(`Safety review operator queue (no raw images)
  Required environment: --env preview|production [--remote]
  Read-only:
    list [--state open|awaiting_information|escalated|closed]
    show --case CASE_UUID [--include-message]   # --include-message contains private support text/email; use only on secured terminal
  Explicit writes require --apply:
    init --apply                            # create tables; no existing data deletion
    open --kind safety_report|safety_appeal [--job VERIFIED_JOB_REF] --apply
    decide --case CASE_UUID --action ACTION --reason REASON --operator OPERATOR_REF [--job VERIFIED_JOB_REF] --apply
  Actions: ${[...REVIEW_ACTIONS].join(', ')}
  Reasons: ${[...REVIEW_REASONS].join(', ')}
  For hold/restrict/release/restore, verify the target independently; never act solely on a reporter's claim.
  release_hold does not override any automated moderation decision.`);
}
try{
  if(!cmd||cmd==='--help'||cmd==='help'){help();process.exit(0);}
  requireValue(env==='preview'||env==='production','Choose --env preview or production explicitly.');
  if(job!==null)requireValue(isJobReference(job),'Invalid job reference.');
  switch(cmd){
    case 'init':{
      requireValue(apply,'Schema setup requires --apply.');
      requireValue(readFileSync(sqlFile,'utf8').includes('ai_safety_review_cases'),'Migration not found.');
      query(null,{file:true}); console.log('Initialized review schema.'); break;
    }
    case 'list':{
      const state=get('--state')??'open';
      requireValue(['open','awaiting_information','escalated','closed'].includes(state),'Invalid state.');
      console.table(query(`SELECT id,kind,claimed_job_id,state,created_at,updated_at FROM ai_safety_review_cases WHERE state=${quote(state)} ORDER BY created_at LIMIT 100`));
      break;
    }
    case 'show':{
      requireValue(isCaseId(id),'Valid --case UUID required.');
      const rows=query(`SELECT id,kind,claimed_job_id,state,created_at,updated_at FROM ai_safety_review_cases WHERE id=${quote(id)}`);
      requireValue(rows.length===1,'Case not found.');
      console.table(rows);
      console.table(query(`SELECT job_id,action,reason_code,operator_ref,created_at FROM ai_safety_review_decisions WHERE case_id=${quote(id)} ORDER BY created_at,id`));
      if(args.includes('--include-message')){
        // Display only on the operator's local terminal, never in public logs.
        const msgs=query(`SELECT m.payload FROM ai_safety_review_cases c JOIN shipsite_contact_messages m ON c.contact_message_id=m.id WHERE c.id=${quote(id)}`);
        console.log(msgs.length?JSON.stringify(JSON.parse(msgs[0].payload),null,2):'Case opened manually; refer to the original support inbox.');
      }
      break;
    }
    case 'open':{
      requireValue(apply,'Opening a case requires --apply.');
      requireValue(['safety_report','safety_appeal'].includes(kind),'Invalid --kind.');
      const caseId=crypto.randomUUID(), at=new Date().toISOString();
      query(`INSERT INTO ai_safety_review_cases(id,contact_message_id,kind,claimed_job_id,state,created_at,updated_at) VALUES(${quote(caseId)},${quote('manual:'+caseId)},${quote(kind)},${quote(job)},'open',${quote(at)},${quote(at)})`);
      console.log('Opened case:',caseId);break;
    }
    case 'decide':{
      requireValue(apply,'An operator decision requires --apply.');
      requireValue(isCaseId(id),'Valid --case UUID required.');
      requireValue(REVIEW_ACTIONS.has(action),'Invalid --action.');
      requireValue(REVIEW_REASONS.has(reason),'Invalid --reason.');
      requireValue(typeof operator==='string'&&/^[A-Za-z0-9_.-]{1,64}$/.test(operator),'Valid non-sensitive --operator label required.');
      if(['hold_output','release_hold','restrict_account','restore_account'].includes(action))requireValue(job!==null,'Independently verified --job is required for enforcement.');
      const decisionId=crypto.randomUUID(),at=new Date().toISOString();
      // Triggers verify targets, append evidence and apply effects atomically.
      query(`INSERT INTO ai_safety_review_decisions(id,case_id,job_id,action,reason_code,operator_ref,created_at) VALUES(${[decisionId,id,job,action,reason,operator,at].map(quote).join(',')})`);
      console.log('Recorded operator decision:',decisionId);break;
    }
    default:throw Error('Unknown command. Use --help.');
  }
}catch(e){console.error(e.message);process.exitCode=1;}
