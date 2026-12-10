const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8',{fatal:true});

export function keyEncryptionConfigured(env) {
  return /^[0-9a-f]{64}$/i.test(env.BOTTLE_RECOVERY_KEY_V2 ?? '');
}

export function masterBytes(env,version) {
  const value=version===1?env.BOTTLE_KEY_ENCRYPTION_SECRET:version===2?env.BOTTLE_RECOVERY_KEY_V2:null;
  if(typeof value!=='string'||!(/^[0-9a-f]{64}$/i.test(value)))throw Error('MASTER_KEY_UNAVAILABLE');
  return Uint8Array.from(value.match(/../g),pair=>parseInt(pair,16));
}

export function parseCiphertext(stored) {
  if(typeof stored!=='string')throw Error('INVALID_CIPHERTEXT');
  const version=stored.startsWith('v2:')?2:1;
  const encoded=version===2?stored.slice(3):stored;
  if(!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))throw Error('INVALID_CIPHERTEXT');
  const bytes=Uint8Array.from(atob(encoded),char=>char.charCodeAt(0));
  if(bytes.length<28)throw Error('INVALID_CIPHERTEXT');
  return {version,bytes};
}

export function encodeV2(iv,cipher) {
  const bytes=new Uint8Array(iv.length+cipher.length);
  bytes.set(iv);bytes.set(cipher,iv.length);
  let binary='';
  for(let i=0;i<bytes.length;i+=4096)binary+=String.fromCharCode(...bytes.subarray(i,i+4096));
  return 'v2:'+btoa(binary);
}

export async function derivedV2Key(env,purpose) {
  const master=await crypto.subtle.importKey('raw',masterBytes(env,2),'HKDF',false,['deriveKey']);
  return crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:encoder.encode('MESSAGE-BOTTLE/v2'),info:encoder.encode(purpose)},master,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}

async function encryptionKey(env,version) {
  if(version===2)return derivedV2Key(env,'queued-api-key');
  return crypto.subtle.importKey('raw',masterBytes(env,1),'AES-GCM',false,['decrypt']);
}

function cipherParams(iv,bottleId,version) {
  return {name:'AES-GCM',iv,additionalData:encoder.encode(version===1?bottleId:JSON.stringify(['message-bottle-api-key-v2',bottleId]))};
}

export async function encryptBottleKey(env,bottleId,apiKey) {
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const encrypted=new Uint8Array(await crypto.subtle.encrypt(cipherParams(iv,bottleId,2),await encryptionKey(env,2),encoder.encode(apiKey)));
  return encodeV2(iv,encrypted);
}

export async function decryptBottleKey(env,bottleId,storedKey) {
  const {version,bytes}=parseCiphertext(storedKey);
  const plaintext=await crypto.subtle.decrypt(cipherParams(bytes.slice(0,12),bottleId,version),await encryptionKey(env,version),bytes.slice(12));
  return decoder.decode(plaintext);
}
