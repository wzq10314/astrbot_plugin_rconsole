// Fixed adapter error codes only: never expose raw response bodies or retry an unknown delivery.
export const ADAPTER_ERRORS = new Set([
 'AdapterSendTimeout','AdapterSendError','AdapterSendRejected','AdapterMediaError'
]);
export function rpcError(packet) {
 const code=ADAPTER_ERRORS.has(packet?.error_code)?packet.error_code:undefined;
 const error=new Error(code || 'AstrBot adapter operation failed');
 if(code)error.code=code;
 return error;
}
export async function optionalPreview(send,diagnostic=()=>{}) {
 try{return await send()}
 catch(error){
  if(!['AdapterSendTimeout','AdapterSendError','AdapterSendRejected'].includes(error?.code))throw error;
  // The preview is optional, not the final video. Do not retry, and do not claim it was delivered.
  diagnostic({stage:'route',event:'error',error:error.code});
  return null;
 }
}
