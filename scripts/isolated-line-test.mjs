// Local-only acceptance test. Never deploy this harness or run against production D1.
import {createRequire} from 'node:module';
import {realpathSync,readFileSync} from 'node:fs';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {periods} from '../dist/periods.mjs';
import {decryptContent} from '../bottle-content.mjs';
import {decryptBottleKey} from '../bottle-keys.mjs';

const real=process.argv.length===3&&process.argv[2]==='--real';
const mock=process.argv.length===3&&process.argv[2]==='--mock';
const marker='MESSAGE BOTTLE 隔離配信テスト';
const files=['worker.mjs','line-login.mjs','bottle-keys.mjs','bottle-content.mjs','dist/periods.mjs','dist/letter.mjs'];

const harness = `
import worker from './worker.mjs';
const outboundFetch=globalThis.fetch.bind(globalThis);
let expected=null,aiCalls=0,lineCalls=0,lineStatus=0;
globalThis.fetch=async(input,init)=>{
 const req=new Request(input,init);
 if(!expected||req.method!=='POST'||req.redirect!=='manual')throw Error('TEST_REQUEST_BLOCKED');
 const body=JSON.parse(init.body);
 if(req.url==='https://api.openai.com/v1/responses'){
  if(++aiCalls!==1||body.input!==expected.marker||req.headers.get('Authorization')!=='Bearer '+expected.fixtureKey)throw Error('TEST_AI_BLOCKED');
  // No OpenAI traffic or cost. Fixed synthetic reply.
  return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:'隔離テストの返信です。実際の予約配信とは無関係です。',annotations:[{type:'url_citation',url:'https://example.org/'}]}]}]});
 }
 if(req.url==='https://api.line.me/v2/bot/message/push'){
  if(++lineCalls!==1||body.to!==expected.recipient||req.headers.get('X-Line-Retry-Key')!==expected.id||
     req.headers.get('Authorization')!=='Bearer '+expected.token||
     !Array.isArray(body.messages)||body.messages.length!==1||!body.messages[0].text.includes(expected.marker))throw Error('TEST_LINE_BLOCKED');
  const response=expected.real?await outboundFetch(req):new Response(null,{status:200});
  lineStatus=response.status;
  return response;
 }
 throw Error('TEST_NETWORK_BLOCKED');
};
export default {async fetch(r,e){
 const p=new URL(r.url).pathname;
 if(p==='/__test_due'){
  if(expected)return new Response(null,{status:409});
  const {id,marker,fixtureKey}=await r.json();
  expected={id,marker,fixtureKey,recipient:e.TEST_RECIPIENT,token:e.LINE_CHANNEL_ACCESS_TOKEN,real:e.TEST_MODE==='real'};
  let promise;worker.scheduled({},e,{waitUntil(p){promise=p}});
  await promise;
  return Response.json({aiCalls,lineCalls,lineStatus});
 }
 return worker.fetch(r,e);
}}
`;

async function main(){
 if(!real&&!mock)throw Error('MODE_REQUIRED');
 let input={token:'local-fixture-token',recipient:'U'+'a'.repeat(32)};
 if(real){
  let raw='';
  for await(const chunk of process.stdin){raw+=chunk;if(raw.length>8192)throw Error('INPUT_TOO_LARGE');}
  input=JSON.parse(raw);
  if(input.confirm!==true||typeof input.token!=='string'||!(/^[!-~]{16,2048}$/.test(input.token))||!(/^U[a-f0-9]{32}$/i.test(input.recipient)))throw Error('INVALID_LOCAL_INPUT');
 }
 const {Miniflare,convertV4MiniflareOptions}=createRequire(realpathSync('node_modules/wrangler/package.json'))('miniflare');
 const bindings={LINE_CHANNEL_SECRET:'local-only-fixture',LINE_CHANNEL_ACCESS_TOKEN:input.token,LINE_OFFICIAL_ID:'@fixture',BOTTLE_RECOVERY_KEY_V2:randomBytes(32).toString('hex'),TEST_RECIPIENT:input.recipient,TEST_MODE:real?'real':'mock'};
 const mf=new Miniflare(convertV4MiniflareOptions({modules:[{type:'ESModule',path:'isolated-line-harness.mjs',contents:harness},...files.map(path=>({type:'ESModule',path,contents:readFileSync(path,'utf8')}))],modulesRoot:process.cwd(),d1Databases:{DB:'isolated-line-'+randomUUID()},bindings,compatibilityDate:'2026-11-06'}));
 try{
  const db=await mf.getD1Database('DB');
  for(const file of ['0001_initial.sql','0002_bottle_api_key.sql','0003_content_ciphertext.sql']){
   for(const statement of readFileSync('migrations/'+file,'utf8').split(';').map(x=>x.trim()).filter(Boolean))await db.prepare(statement).run();
  }
  const id=randomUUID(),browserKey=randomUUID(),fixtureKey='sk-'+'fixture'.repeat(4);
  const hash=createHash('sha256').update(browserKey).digest('hex');
  await db.prepare('INSERT INTO connections(browser_hash,expires_at,line_id) VALUES(?,?,?)').bind(hash,Date.now()+60000,input.recipient).run();
  const call=(p,body)=>mf.dispatchFetch('https://test.local'+p,{method:'POST',headers:{Origin:'https://test.local','Content-Type':'application/json'},body:JSON.stringify(body)});
  const launched=await call('/api/launch',{id,browserKey,message:marker,period:periods[0][0],apiKey:fixtureKey});
  assert.equal(launched.status,200);assert.deepEqual(await launched.json(),{accepted:true});
  const row=()=>db.prepare('SELECT * FROM bottles WHERE id=?').bind(id).first();
  const before=await row();
  assert.equal(before.message,'');assert.match(before.message_ciphertext,/^v2:/);assert.match(before.encrypted_api_key,/^v2:/);
  assert.equal(await decryptContent(bindings,id,'message',before.message_ciphertext),marker);
  assert.equal(await decryptBottleKey(bindings,id,before.encrypted_api_key),fixtureKey);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM bottles').first()).n,1);
  await db.prepare('UPDATE bottles SET next_at=0 WHERE id=?').bind(id).run();
  const response=await call('/__test_due',{id,marker,fixtureKey});
  assert.equal(response.status,200);
  const stats=await response.json();
  if(Number.isInteger(stats.lineStatus)&&stats.lineStatus>=0&&stats.lineStatus<=599)console.log('LINE_HTTP_STATUS='+stats.lineStatus);
  assert.equal(stats.aiCalls,1);assert.equal(stats.lineCalls,1);assert.equal(stats.lineStatus,200);
  const after=await row();
  assert.equal(after.state,'sent');assert.equal(after.reply,null);assert.match(after.reply_ciphertext,/^v2:/);assert.equal(after.encrypted_api_key,null);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM bottles').first()).n,1);
  console.log(real?'ISOLATED_REAL_LINE_ACCEPTED':'ISOLATED_MOCK_LINE_PASSED');
 }finally{await mf.dispose();}
}
main().catch(()=>{console.error('ISOLATED_TEST_FAILED');process.exitCode=1;});
