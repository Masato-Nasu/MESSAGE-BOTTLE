import assert from 'node:assert/strict';
import {test} from 'node:test';
import {encryptContent,decryptContent,hydrateContent} from '../bottle-content.mjs';
import {encryptBottleKey,decryptBottleKey,keyEncryptionConfigured} from '../bottle-keys.mjs';
const env={BOTTLE_KEY_ENCRYPTION_SECRET:'ab'.repeat(32),BOTTLE_RECOVERY_KEY_V2:'ef'.repeat(32)};
test('encrypts UTF-8 and binds ciphertext to bottle and field',async()=>{
 const text='10年後への手紙🌊'.repeat(100);
 const a=await encryptContent(env,'id1','message',text),b=await encryptContent(env,'id1','message',text);
 assert.match(a,/^v2:/);assert.notEqual(a,b);assert(!a.includes(text));assert.equal(await decryptContent(env,'id1','message',a),text);
 await assert.rejects(decryptContent(env,'id2','message',a));
 await assert.rejects(decryptContent(env,'id1','reply',a));
 await assert.rejects(decryptContent({BOTTLE_RECOVERY_KEY_V2:'cd'.repeat(32)},'id1','message',a));
 const tampered=Uint8Array.from(atob(a.slice(3)),x=>x.charCodeAt(0));tampered[tampered.length-1]^=1;
 await assert.rejects(decryptContent(env,'id1','message','v2:'+btoa(String.fromCharCode(...tampered))));
});
test('legacy plaintext and new rows hydrate without data deletion',async()=>{
 const legacy={id:'old',message:'以前の手紙',reply:'以前の返信'};
 assert.deepEqual(await hydrateContent({},legacy),legacy);
 const row={id:'new',message:'',reply:null,message_ciphertext:await encryptContent(env,'new','message','新規手紙'),reply_ciphertext:await encryptContent(env,'new','reply','新規返信')};
 const out=await hydrateContent(env,row);assert.equal(out.message,'新規手紙');assert.equal(out.reply,'新規返信');assert.equal(row.message,'');
 await assert.rejects(hydrateContent({},row));
});
test('missing encryption configuration fails closed for new content',async()=>{
 await assert.rejects(encryptContent({},'id','message','secret'),/CONTENT_KEY_UNAVAILABLE/);
});

test('v1 API-key and content ciphertext remain readable; new writes require v2',async()=>{
 const enc=new TextEncoder(),raw=Uint8Array.from({length:32},()=>0xab),id='legacy-id';
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const aes=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt']);
 const hkdf=await crypto.subtle.importKey('raw',raw,'HKDF',false,['deriveKey']);
 const ck=await crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:enc.encode('MESSAGE-BOTTLE/content/v1'),info:enc.encode('letter-and-reply')},hkdf,{name:'AES-GCM',length:256},false,['encrypt']);
 const make=async(key,aad,value)=>btoa(String.fromCharCode(...iv,...new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(aad)},key,enc.encode(value)))));
 const oldApi=await make(aes,id,'legacy-fixture');
 const oldText=await make(ck,JSON.stringify(['message-bottle-content-v1',id,'message']),'旧手紙');
 const oldOnly={BOTTLE_KEY_ENCRYPTION_SECRET:env.BOTTLE_KEY_ENCRYPTION_SECRET};
 const newOnly={BOTTLE_RECOVERY_KEY_V2:env.BOTTLE_RECOVERY_KEY_V2};
 assert.equal(await decryptBottleKey(env,id,oldApi),'legacy-fixture');
 assert.equal(await decryptContent(env,id,'message',oldText),'旧手紙');
 assert.equal(await decryptBottleKey(oldOnly,id,oldApi),'legacy-fixture');
 assert.equal(keyEncryptionConfigured(oldOnly),false);
 await assert.rejects(encryptBottleKey(oldOnly,id,'new'));
 await assert.rejects(encryptContent(oldOnly,id,'message','new'));
 const key=await encryptBottleKey(env,id,'new-fixture');
 const msg=await encryptContent(env,id,'message','新手紙');
 assert.match(key,/^v2:/);assert.match(msg,/^v2:/);
 assert.equal(await decryptBottleKey(newOnly,id,key),'new-fixture');
 assert.equal(await decryptContent(newOnly,id,'message',msg),'新手紙');
 await assert.rejects(decryptBottleKey(oldOnly,id,key));
 await assert.rejects(decryptBottleKey(newOnly,id,oldApi));
 await assert.rejects(decryptContent(newOnly,id,'message',oldText));
 await assert.rejects(decryptBottleKey(env,id,msg));
 await assert.rejects(decryptContent(env,id,'message',key));
 await assert.rejects(decryptBottleKey(env,'other',key));
 await assert.rejects(decryptBottleKey(env,id,key.replace('v2:','v3:')));
});
