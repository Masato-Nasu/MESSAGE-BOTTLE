import {keyEncryptionConfigured} from './bottle-keys.mjs';
const enc=new TextEncoder(),dec=new TextDecoder('utf-8',{fatal:true});
async function contentKey(env){
 if(!keyEncryptionConfigured(env))throw Error('CONTENT_KEY_UNAVAILABLE');
 const raw=Uint8Array.from(env.BOTTLE_KEY_ENCRYPTION_SECRET.match(/../g),x=>parseInt(x,16));
 const master=await crypto.subtle.importKey('raw',raw,'HKDF',false,['deriveKey']);
 return crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:enc.encode('MESSAGE-BOTTLE/content/v1'),info:enc.encode('letter-and-reply')},master,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
function params(iv,id,field){
 if(!['message','reply'].includes(field))throw Error('INVALID_CONTENT_FIELD');
 return {name:'AES-GCM',iv,additionalData:enc.encode(JSON.stringify(['message-bottle-content-v1',id,field]))};
}
export async function encryptContent(env,id,field,value){
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const cipher=new Uint8Array(await crypto.subtle.encrypt(params(iv,id,field),await contentKey(env),enc.encode(value)));
 const bytes=new Uint8Array(iv.length+cipher.length);bytes.set(iv);bytes.set(cipher,iv.length);
 let binary='';for(let i=0;i<bytes.length;i+=4096)binary+=String.fromCharCode(...bytes.subarray(i,i+4096));
 return btoa(binary);
}
export async function decryptContent(env,id,field,stored){
 const bytes=Uint8Array.from(atob(stored),x=>x.charCodeAt(0));
 if(bytes.length<28)throw Error('INVALID_CONTENT');
 return dec.decode(await crypto.subtle.decrypt(params(bytes.slice(0,12),id,field),await contentKey(env),bytes.slice(12)));
}
export async function hydrateContent(env,row){
 return {...row,
  message:row.message_ciphertext==null?row.message:await decryptContent(env,row.id,'message',row.message_ciphertext),
  reply:row.reply_ciphertext==null?row.reply:await decryptContent(env,row.id,'reply',row.reply_ciphertext)};
}
