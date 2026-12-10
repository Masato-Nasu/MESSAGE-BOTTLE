import {masterBytes,parseCiphertext,encodeV2,derivedV2Key} from './bottle-keys.mjs';
const enc=new TextEncoder(),dec=new TextDecoder('utf-8',{fatal:true});
async function contentKey(env,version){
 if(version===2){
  try{return await derivedV2Key(env,'letter-and-reply');}catch{throw Error('CONTENT_KEY_UNAVAILABLE');}
 }
 let raw;try{raw=masterBytes(env,1);}catch{throw Error('CONTENT_KEY_UNAVAILABLE');}
 const master=await crypto.subtle.importKey('raw',raw,'HKDF',false,['deriveKey']);
 return crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:enc.encode('MESSAGE-BOTTLE/content/v1'),info:enc.encode('letter-and-reply')},master,{name:'AES-GCM',length:256},false,['decrypt']);
}
function params(iv,id,field,version){
 if(!['message','reply'].includes(field))throw Error('INVALID_CONTENT_FIELD');
 return {name:'AES-GCM',iv,additionalData:enc.encode(JSON.stringify(['message-bottle-content-v'+version,id,field]))};
}
export async function encryptContent(env,id,field,value){
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const cipher=new Uint8Array(await crypto.subtle.encrypt(params(iv,id,field,2),await contentKey(env,2),enc.encode(value)));
 return encodeV2(iv,cipher);
}
export async function decryptContent(env,id,field,stored){
 const {version,bytes}=parseCiphertext(stored);
 return dec.decode(await crypto.subtle.decrypt(params(bytes.slice(0,12),id,field,version),await contentKey(env,version),bytes.slice(12)));
}
export async function hydrateContent(env,row){
 return {...row,
  message:row.message_ciphertext==null?row.message:await decryptContent(env,row.id,'message',row.message_ciphertext),
  reply:row.reply_ciphertext==null?row.reply:await decryptContent(env,row.id,'reply',row.reply_ciphertext)};
}
