import assert from 'node:assert/strict';
import {test} from 'node:test';
import {encryptContent,decryptContent,hydrateContent} from '../bottle-content.mjs';
const env={BOTTLE_KEY_ENCRYPTION_SECRET:'ab'.repeat(32)};
test('encrypts UTF-8 and binds ciphertext to bottle and field',async()=>{
 const text='10年後への手紙🌊'.repeat(100);
 const a=await encryptContent(env,'id1','message',text),b=await encryptContent(env,'id1','message',text);
 assert.notEqual(a,b);assert(!a.includes(text));assert.equal(await decryptContent(env,'id1','message',a),text);
 await assert.rejects(decryptContent(env,'id2','message',a));
 await assert.rejects(decryptContent(env,'id1','reply',a));
 await assert.rejects(decryptContent({BOTTLE_KEY_ENCRYPTION_SECRET:'cd'.repeat(32)},'id1','message',a));
 const tampered=Uint8Array.from(atob(a),x=>x.charCodeAt(0));tampered[tampered.length-1]^=1;
 await assert.rejects(decryptContent(env,'id1','message',btoa(String.fromCharCode(...tampered))));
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
