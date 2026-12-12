import {createRequire} from 'node:module';
import {realpathSync,readFileSync} from 'node:fs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {periods} from '../dist/periods.mjs';
import {decryptContent} from '../bottle-content.mjs';

const requireRuntime=createRequire(realpathSync('node_modules/wrangler/package.json'));
const {Miniflare,convertV4MiniflareOptions}=requireRuntime('miniflare');
const files=['worker.mjs','line-login.mjs','bottle-keys.mjs','bottle-content.mjs','dist/periods.mjs','dist/letter.mjs'];
const master='ab'.repeat(32);
const bindings={LINE_CHANNEL_SECRET:'fixture',LINE_CHANNEL_ACCESS_TOKEN:'fixture',LINE_OFFICIAL_ID:'@fixture',BOTTLE_KEY_ENCRYPTION_SECRET:master,BOTTLE_RECOVERY_KEY_V2:'ef'.repeat(32),OPENAI_API_KEY:'legacy-fixture'};
// This harness exists only in the in-memory test runtime, never in deployed files.
const harness = `
import worker from './worker.mjs';
let mode='success', expected='', aiCalls=0,lineCalls=0, lastRetry='';
globalThis.fetch=async (input,init)=>{
 // Construct a real workerd Request so unsupported redirect modes cannot pass mocks.
 const outbound=new Request(input,init);
 if(outbound.redirect!=='manual')throw Error('TEST_UNSAFE_REDIRECT');
 const url=outbound.url;
 const body=JSON.parse(init.body);
 if(url==='https://api.openai.com/v1/responses'){
  if(JSON.parse(init.body).model!=='gpt-6-luna')throw Error('Unexpected model: retirement migration regression');
  if(body.input!==expected||init.redirect!=='manual')throw Error('TEST_UNEXPECTED_AI');
  aiCalls++;
  return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:'お手紙をありがとうございます。',annotations:[{type:'url_citation',url:'https://example.org/article'}]}]}]});
 }
 if(url==='https://api.line.me/v2/bot/message/push'){
  if(!body.messages[0].text.includes(expected)||init.redirect!=='manual')throw Error('TEST_UNEXPECTED_LINE');
  lineCalls++;lastRetry=init.headers['X-Line-Retry-Key'];
  return new Response(null,{status:mode==='fail'?500:200});
 }
 throw Error('TEST_NETWORK_DISABLED');
};
export default {async fetch(r,e){
 const p=new URL(r.url).pathname;
 if(p==='/__test_stats')return Response.json({aiCalls,lineCalls,lastRetry});
 if(p==='/__test_due'||p==='/__test_wrong_key'){
  const test=await r.json();mode=test.mode;expected=test.message;
  let promise;worker.scheduled({},p==='/__test_wrong_key'?{...e,BOTTLE_RECOVERY_KEY_V2:'cd'.repeat(32)}:e,{waitUntil(p){promise=p}});
  await promise;return new Response('ok');
 }
 return worker.fetch(r,e);
}}
`;
test('Cloudflare local Worker and D1: migration, encrypted letter, retry, wrong key and legacy delivery',async()=>{
 const mf=new Miniflare(convertV4MiniflareOptions({modules:[
 {type:'ESModule',path:'test-harness.mjs',contents:harness},
 ...files.map(path=>({type:'ESModule',path,contents:readFileSync(path,'utf8')}))
 ],modulesRoot:process.cwd(),d1Databases:{DB:'message-bottle-local-test'},bindings,compatibilityDate:'2026-11-06'}));
 try{
  const db=await mf.getD1Database('DB');
  async function migrate(file){
   const sql=readFileSync('migrations/'+file,'utf8');
   for(const statement of sql.split(';').map(x=>x.trim()).filter(Boolean))await db.prepare(statement).run();
  }
  await migrate('0001_initial.sql');await migrate('0002_bottle_api_key.sql');
  const old=randomUUID(),oldMessage='以前の予約手紙です。';
  await db.prepare('INSERT INTO bottles(id,line_id,message,created_at,due_at,next_at) VALUES(?,?,?,?,?,?)').bind(old,'legacy-test-user',oldMessage,0,0,Date.now()+3600000).run();
  await migrate('0003_content_ciphertext.sql');
  const row=async id=>db.prepare('SELECT * FROM bottles WHERE id=?').bind(id).first();
  assert.equal((await row(old)).message,oldMessage);
  assert.equal((await row(old)).message_ciphertext,null);
  const browserKey=randomUUID(),id=randomUUID(),message='未来へのテスト手紙です。';
  await db.prepare('INSERT INTO connections(browser_hash,expires_at,line_id) VALUES(?,?,?)').bind(createHash('sha256').update(browserKey).digest('hex'),Date.now()+60000,'test-line-user').run();
  const call=(path,options={})=>mf.dispatchFetch('https://test.local'+path,options);
  const launched=await call('/api/launch',{method:'POST',headers:{Origin:'https://test.local','Content-Type':'application/json'},body:JSON.stringify({id,browserKey,message,period:periods[0][0],apiKey:'sk-'+'fixture'.repeat(4)})});
  assert.equal(launched.status,200);assert.deepEqual(await launched.json(),{accepted:true});
  let r=await row(id);
  assert.equal(r.message,'');assert.match(r.message_ciphertext,/^v2:/);assert.match(r.encrypted_api_key,/^v2:/);assert.equal(await decryptContent(bindings,id,'message',r.message_ciphertext),message);
  await db.prepare('UPDATE bottles SET next_at=0, attempts=7 WHERE id=?').bind(id).run();
  const due=(path,mode,message)=>call(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode,message})});
  assert.equal((await due('/__test_wrong_key','success',message)).status,200);
  let after=await row(id);assert.equal(after.state,'pending');assert.equal(after.attempts,7);assert.equal(after.encrypted_api_key,r.encrypted_api_key);
  // Reset the synthetic attempt count after proving failure doesn't consume attempts.
  await db.prepare('UPDATE bottles SET next_at=0, attempts=0 WHERE id=?').bind(id).run();
  assert.equal((await due('/__test_due','fail',message)).status,200);
  after=await row(id);assert.equal(after.state,'pending');assert.equal(after.reply,null);assert(after.reply_ciphertext);assert.equal(after.encrypted_api_key,null);
  const first=await (await call('/__test_stats')).json();assert.equal(first.aiCalls,1);assert.equal(first.lineCalls,1);assert.equal(first.lastRetry,id);
  await db.prepare('UPDATE bottles SET next_at=0 WHERE id=?').bind(id).run();
  assert.equal((await due('/__test_due','success',message)).status,200);assert.equal((await row(id)).state,'sent');
  const second=await (await call('/__test_stats')).json();assert.equal(second.aiCalls,1);assert.equal(second.lineCalls,2);assert.equal(second.lastRetry,first.lastRetry);
  await db.prepare('UPDATE bottles SET next_at=0 WHERE id=?').bind(old).run();
  assert.equal((await due('/__test_due','success',oldMessage)).status,200);
  after=await row(old);assert.equal(after.state,'sent');assert.equal(after.message,oldMessage);assert(after.reply_ciphertext);
  const final=await (await call('/__test_stats')).json();assert.equal(final.aiCalls,2);assert.equal(final.lineCalls,3);
 }finally{await mf.dispose();}
});
