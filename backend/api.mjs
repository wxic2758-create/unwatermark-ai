export async function api(request,env,url){
 const p=url.pathname, reply=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}}),err=(name,status)=>reply({error:name},status);
 if(request.method==='POST' && request.headers.get('Origin')!==url.origin && p!=='/api/pay/webhook')return err('invalid_origin',403);
 if(['/api/auth/config','/api/auth/google/start','/api/auth/google/callback'].includes(p)&&request.method==='GET')return err('google_not_connected',503);
 if(p==='/api/auth/me'&&request.method==='GET')return reply({account:null});
 if(p==='/api/auth/logout'&&request.method==='POST')return reply({ok:true});
 if(p==='/api/pay/status'&&request.method==='GET')return reply({keysBound:false,mode:'test'});
 if(p.startsWith('/api/pay/'))return err('payments_not_connected',503);
 if(p==='/api/batch/access'||p==='/api/batch/export')return err('unauthenticated',401);
 if(p!=='/api/_site/contact')return err('not_found',404);
 if(request.method!=='POST')return err('method_not_allowed',405);
 if(!request.headers.get('Content-Type')?.startsWith('application/json'))return err('unsupported_media_type',415);
 if(Number(request.headers.get('Content-Length'))>16384)return err('body_too_large',413);
 const raw=await request.text();if(new TextEncoder().encode(raw).length>16384)return err('body_too_large',413);
 let data;try{data=JSON.parse(raw)}catch{return err('invalid_request',400)}
 if(!data||Object.keys(data).some(k=>!['email','message'].includes(k))||typeof data.email!=='string'||data.email.length>254||!/^\S+@\S+\.\S+$/.test(data.email)||typeof data.message!=='string'||!data.message.trim()||data.message.trim().length>4000)return err('invalid_request',400);
 try{const now=Date.now(),visitor=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(Math.floor(now/3600000)+':'+request.headers.get('CF-Connecting-IP'))))).join('-');await env.DB.prepare('DELETE FROM contact_limits WHERE expires < ?').bind(now).run();const limit=await env.DB.prepare('INSERT INTO contact_limits VALUES(?,?,1) ON CONFLICT(visitor) DO UPDATE SET count=count+1 RETURNING count').bind(visitor,now+3600000).first();if(limit.count>5)return err('rate_limited',429);await env.DB.prepare('INSERT INTO shipsite_contact_messages VALUES(?,?,?,?)').bind(crypto.randomUUID(),p,JSON.stringify({email:data.email,message:data.message.trim()}),new Date().toISOString()).run();return reply({ok:true})}catch{return err('storage_unavailable',503)}
}
