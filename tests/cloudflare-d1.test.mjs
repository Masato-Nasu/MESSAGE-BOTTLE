import {createRequire} from 'node:module';
import {realpathSync,readFileSync} from 'node:fs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {periods} from '../dist/periods.mjs';
import {decryptContent} from '../bottle-content.mjs';

const requireRuntime=createRequire(realpathSync('node_modules/wrangler/package.json'));
const {Miniflare,convertV4MiniflareOptions}=requireRuntime('miniflare');
const {MockAgent}=requireRuntime('undici');
const files=['worker.mjs','line-login.mjs','bottle-keys.mjs','bottle-content.mjs','dist/periods.mjs','dist/letter.mjs'];
const master='ab'.repeat(32);
const bindings={LINE_CHANNEL_SECRET:'fixture',LINE_CHANNEL_ACCESS_TOKEN:'fixture',LINE_OFFICIAL_ID:'@fixture',BOTTLE_KEY_ENCRYPTION_SECRET:master,OPENAI_API_KEY:'legacy-fixture'};
// This harness exists only in the in-memory test runtime, never in deployed files.
const harness="import worker from './worker.mjs';export default {async fetch(r,e){const p=new URL(r.url).pathname;if(p==='/__test_due'||p==='/__test_wrong_key'){let promise;worker.scheduled({},p==='/__test_wrong_key'?{...e,BOTTLE_KEY_ENCRYPTION_SECRET:'cd'.repeat(32)}:e,{waitUntil(p){promise=p}});await promise;return new Response('ok')}return worker.fetch(r,e)}}";
test('Cloudflare local Worker and D1: migration, encrypted letter, retry, wrong key and legacy delivery',async()=>{
 const mock=new MockAgent();mock.disableNetConnect();
 const openai=mock.get('https://api.openai.com'),line=mock.get('https://api.line.me');
 const mf=new Miniflare(convertV4MiniflareOptions({modules:[
 {type:'ESModule',path:'test-harness.mjs',contents:harness},
 ...files.map(path=>({type:'ESModule',path,contents:readFileSync(path,'utf8')}))
 ],modulesRoot:process.cwd(),d1Databases:{DB:'message-bottle-local-test'},bindings,compatibilityDate:'2026-11-06',fetchMock:mock}));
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
  assert.equal(r.message,'');assert.equal(await decryptContent(bindings,id,'message',r.message_ciphertext),message);
  await db.prepare('UPDATE bottles SET next_at=0, attempts=7 WHERE id=?').bind(id).run();
  assert.equal((await call('/__test_wrong_key')).status,200);
  let after=await row(id);assert.equal(after.state,'pending');assert.equal(after.attempts,7);assert.equal(after.encrypted_api_key,r.encrypted_api_key);
  // Reset the synthetic attempt count after proving failure doesn't consume attempts.
  await db.prepare('UPDATE bottles SET next_at=0, attempts=0 WHERE id=?').bind(id).run();
  const aiReply=JSON.stringify({status:'completed',output:[{type:'message',content:[{type:'output_text',text:'お手紙をありがとうございます。',annotations:[{type:'url_citation',url:'https://example.org/article'}]}]}]});
  openai.intercept({method:'POST',path:'/v1/responses',body:body=>JSON.parse(body).input===message}).reply(200,aiReply,{headers:{'content-type':'application/json'}});
  line.intercept({method:'POST',path:'/v2/bot/message/push',body:body=>JSON.parse(body).messages[0].text.includes(message)}).reply(500,'');
  assert.equal((await call('/__test_due')).status,200);
  after=await row(id);assert.equal(after.state,'pending');assert.equal(after.reply,null);assert(after.reply_ciphertext);assert.equal(after.encrypted_api_key,null);
  await db.prepare('UPDATE bottles SET next_at=0 WHERE id=?').bind(id).run();
  line.intercept({method:'POST',path:'/v2/bot/message/push',body:body=>JSON.parse(body).messages[0].text.includes(message)}).reply(200,'');
  assert.equal((await call('/__test_due')).status,200);assert.equal((await row(id)).state,'sent');
  await db.prepare('UPDATE bottles SET next_at=0 WHERE id=?').bind(old).run();
  openai.intercept({method:'POST',path:'/v1/responses',body:body=>JSON.parse(body).input===oldMessage}).reply(200,aiReply,{headers:{'content-type':'application/json'}});
  line.intercept({method:'POST',path:'/v2/bot/message/push',body:body=>JSON.parse(body).messages[0].text.includes(oldMessage)}).reply(200,'');
  assert.equal((await call('/__test_due')).status,200);
  after=await row(old);assert.equal(after.state,'sent');assert.equal(after.message,oldMessage);assert(after.reply_ciphertext);
  mock.assertNoPendingInterceptors();
 }finally{await mf.dispose();await mock.close();}
});
