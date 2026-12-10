import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import worker from '../worker.mjs';
import {periods} from '../dist/periods.mjs';
import {decryptContent} from '../bottle-content.mjs';
function fixture(){
 const sql=new DatabaseSync(':memory:');
 for(const file of ['0001_initial.sql','0002_bottle_api_key.sql','0003_content_ciphertext.sql'])sql.exec(readFileSync(new URL('../migrations/'+file,import.meta.url),'utf8'));
 const DB={prepare(q){return{bind(...v){return{first:async()=>sql.prepare(q).get(...v),all:async()=>({results:sql.prepare(q).all(...v)}),run:async()=>sql.prepare(q).run(...v)}}}}};
 const env={DB,LINE_CHANNEL_SECRET:'fixture',LINE_CHANNEL_ACCESS_TOKEN:'fixture',LINE_OFFICIAL_ID:'@fixture',BOTTLE_KEY_ENCRYPTION_SECRET:'ab'.repeat(32),BOTTLE_RECOVERY_KEY_V2:'ef'.repeat(32),OPENAI_API_KEY:'legacy-fixture'};
 const browserKey=crypto.randomUUID(),id=crypto.randomUUID(),message='未来への手紙です。';
 async function launch(){
  const hash=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(browserKey))).toString('hex');
  sql.prepare('INSERT INTO connections(browser_hash,expires_at,line_id) VALUES(?,?,?)').run(hash,Date.now()+60000,'test-line-user');
  const r=await worker.fetch(new Request('https://test.example/api/launch',{method:'POST',headers:{Origin:'https://test.example','Content-Type':'application/json'},body:JSON.stringify({id,browserKey,message,period:periods[0][0],apiKey:'sk-'+'fixture'.repeat(4)})}),env);
  assert.equal(r.status,200);assert.deepEqual(await r.json(),{accepted:true});
  sql.prepare('UPDATE bottles SET next_at=0 WHERE id=?').run(id);
 }
 const row=()=>sql.prepare('SELECT * FROM bottles WHERE id=?').get(id);
 async function due(config=env){let promise;worker.scheduled({},config,{waitUntil(p){promise=p;}});await promise;}
 return {sql,env,id,message,launch,row,due};
}
function mock(){
 const calls=[];let lineStatus=200,aiStatus=200;
 const saved=globalThis.fetch;
 globalThis.fetch=async(url,opts)=>{
  calls.push({url,opts,body:JSON.parse(opts.body)});
  assert.equal(opts.redirect,'manual');
  if(url==='https://api.openai.com/v1/responses' && aiStatus!==200)return new Response(null,{status:aiStatus,headers:{Location:'https://example.invalid'}});
  if(url==='https://api.openai.com/v1/responses')return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:'お手紙をありがとうございます。',annotations:[{type:'url_citation',url:'https://example.org/article'}]}]}]});
  assert.equal(url,'https://api.line.me/v2/bot/message/push');
  return new Response(null,{status:lineStatus});
 };
 return {calls,fail(){lineStatus=500},succeed(){lineStatus=200},redirectAI(){aiStatus=302},redirectLine(){lineStatus=302},restore(){globalThis.fetch=saved;}};
}
test('new letter stays encrypted at rest; LINE retry reuses encrypted reply',async()=>{
 const f=fixture(),m=mock();
 try{
  await f.launch();assert.equal(f.row().message,'');assert.equal(await decryptContent(f.env,f.id,'message',f.row().message_ciphertext),f.message);
  m.fail();await f.due();let row=f.row();assert.equal(row.state,'pending');assert.equal(row.reply,null);assert(row.reply_ciphertext);assert.equal(row.encrypted_api_key,null);
  assert.equal(m.calls[0].body.input,f.message);assert(m.calls[1].body.messages[0].text.includes(f.message));
  f.sql.prepare('UPDATE bottles SET next_at=0 WHERE id=?').run(f.id);m.succeed();await f.due();
  assert.equal(f.row().state,'sent');assert.equal(m.calls.length,3);assert.deepEqual(m.calls[1].body,m.calls[2].body);
  assert.equal(m.calls[1].opts.headers['X-Line-Retry-Key'],m.calls[2].opts.headers['X-Line-Retry-Key']);
 }finally{m.restore();f.sql.close();}
});
test('incorrect or missing master key does not exhaust attempts or erase queued key',async()=>{
 const f=fixture(),m=mock();
 try{
  await f.launch();f.sql.prepare('UPDATE bottles SET attempts=7 WHERE id=?').run(f.id);
  const before=f.row();await f.due({...f.env,BOTTLE_RECOVERY_KEY_V2:'cd'.repeat(32)});
  let after=f.row();assert.equal(after.state,'pending');assert.equal(after.attempts,7);assert.equal(after.encrypted_api_key,before.encrypted_api_key);assert.equal(after.message_ciphertext,before.message_ciphertext);assert.equal(m.calls.length,0);
  f.sql.prepare('UPDATE bottles SET next_at=0 WHERE id=?').run(f.id);await f.due({...f.env,BOTTLE_RECOVERY_KEY_V2:''});
  assert.equal(f.row().attempts,7);assert.equal(f.row().state,'pending');assert.equal(m.calls.length,0);
  f.sql.prepare('UPDATE bottles SET next_at=0 WHERE id=?').run(f.id);await f.due();assert.equal(f.row().state,'sent');
 }finally{m.restore();f.sql.close();}
});
test('legacy plaintext pending letter remains deliverable and new reply is encrypted',async()=>{
 const f=fixture(),m=mock();
 try{
  f.sql.prepare("INSERT INTO bottles(id,line_id,message,created_at,due_at,next_at) VALUES(?,?,?,0,0,0)").run(f.id,'test-line-user',f.message);
  await f.due();assert.equal(f.row().state,'sent');assert.equal(f.row().message,f.message);assert.equal(f.row().reply,null);assert(f.row().reply_ciphertext);assert.equal(m.calls.length,2);
 }finally{m.restore();f.sql.close();}
});

test('provider redirects never follow or mark delivery successful',async()=>{
 const f=fixture(),m=mock();
 try{
  await f.launch();
  m.redirectAI();await f.due();
  assert.equal(f.row().state,'pending');assert(f.row().encrypted_api_key);
  assert.equal(m.calls.length,1);
 }finally{m.restore();f.sql.close();}
 const g=fixture(),n=mock();
 try{
  await g.launch();n.redirectLine();await g.due();
  assert.equal(g.row().state,'pending');assert(g.row().reply_ciphertext);
  assert.equal(n.calls.length,2);
 }finally{n.restore();g.sql.close();}
});

test('legacy plaintext pending letter waits without a v2 key, without consuming attempts or AI calls',async()=>{
 const f=fixture(),m=mock();
 try{
  f.sql.prepare("INSERT INTO bottles(id,line_id,message,created_at,due_at,next_at) VALUES(?,?,?,0,0,0)").run(f.id,'test-line-user',f.message);
  await f.due({...f.env,BOTTLE_RECOVERY_KEY_V2:''});
  assert.equal(f.row().state,'pending');assert.equal(f.row().attempts,0);assert.equal(m.calls.length,0);
  f.sql.prepare('UPDATE bottles SET next_at=0 WHERE id=?').run(f.id);
  await f.due();assert.equal(f.row().state,'sent');assert.match(f.row().reply_ciphertext,/^v2:/);
 }finally{m.restore();f.sql.close();}
});
