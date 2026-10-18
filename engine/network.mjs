// Guard direct HTTP clients, including node-fetch and axios redirects.
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import {urlToHttpOptions} from 'node:url';
import {syncBuiltinESMExports} from 'node:module';
import {errorMonitor} from 'node:events';
import ipaddr from 'ipaddr.js';
import axios from 'axios';
const MIB=1024*1024;
export const MAX_MEDIA_BYTES=200*MIB;
export const METADATA_MAX_BYTES=64*MIB;
const guardedClients=new WeakMap();
export function mediaLimitBytes(config={}){
 // This is a second bound after the validated AstrBot setting. Never permit
 // Infinity/-1/NaN to turn a media download into an unbounded response.
 const configured=config.mediaMaxSizeMb??config.videoSizeLimit??200;
 if(typeof configured!=='number'||!Number.isInteger(configured)||configured<1)
  throw new TypeError('媒体大小上限必须为正整数');
 return Math.min(configured,200)*MIB;
}
function lowerBound(requested,ceiling){
 return typeof requested==='number'&&Number.isFinite(requested)&&requested>=0
  ?Math.min(Math.floor(requested),ceiling):ceiling;
}
export function configureAxiosLimits(config={},client=axios){
 const mediaMaximum=mediaLimitBytes(config);
 // A stream is bounded by Axios 1.20's streaming maxContentLength guard.
 // Keep JSON/text/API requests on their original smaller 64 MiB allowance.
 const previous=guardedClients.get(client);
 if(previous)client.interceptors.request.eject(previous.interceptor);
 client.defaults.maxContentLength=lowerBound(client.defaults.maxContentLength,mediaMaximum);
 client.defaults.maxBodyLength=lowerBound(client.defaults.maxBodyLength,mediaMaximum);
 const interceptor=client.interceptors.request.use(request=>{
  const binary=['stream','arraybuffer','blob'].includes(request.responseType);
  const ceiling=binary?mediaMaximum:Math.min(METADATA_MAX_BYTES,mediaMaximum);
  request.maxContentLength=lowerBound(request.maxContentLength,ceiling);
  request.maxBodyLength=lowerBound(request.maxBodyLength,mediaMaximum);
  return request;
 },undefined,{synchronous:true});
 // Upstream's OpenAI helper creates a child Axios client. Interceptors are not
 // inherited by axios.create, so keep that client's metadata bound as well.
 const originalCreate=previous?.originalCreate??client.create;
 client.create=function(...args){
  const child=originalCreate.apply(this,args);
  configureAxiosLimits(config,child);
  return child;
 };
 guardedClients.set(client,{interceptor,originalCreate});
 return {mediaMaximum,metadataMaximum:Math.min(METADATA_MAX_BYTES,mediaMaximum),interceptor};
}
function publicAddress(ip){
 try {let value=ipaddr.parse(ip);if(value.kind()==='ipv6'&&value.isIPv4MappedAddress())value=value.toIPv4Address();return value.range()==='unicast'}catch{return false}
}
export function installNetwork(config,diagnostics){
 const trusted=new Set();
 for(const key of ['neteaseCloudAPIServer','kugouApiServer','aiBaseURL']) {
  if(config[key])try{trusted.add(new URL(config[key]).host)}catch{}
 }
 if(config.proxyAddr && config.proxyPort) trusted.add(`${config.proxyAddr}:${config.proxyPort}`);
 for(const mod of [http,https]) {
  const original=mod.request;
  const protocol=mod===https?'https:':'http:';
  mod.request=function(input,options,callback){
   let opts;
   if(typeof input==='string'||input instanceof URL){
    opts=urlToHttpOptions(new URL(input));
    if(typeof options==='object')Object.assign(opts,options);
    else if(typeof options==='function')callback=options;
   }else{opts={...input};if(typeof options==='function')callback=options;}
   const host=String(opts.hostname||opts.host||'').replace(/^\[|\]$/g,'');
   const span=diagnostics?.begin('network',{host,name:typeof opts.method==='string'?opts.method.toUpperCase():'GET'});
   try {
   const port=String(opts.port||(protocol==='https:'?443:80));
   const allowed=trusted.has(`${host}:${port}`)||trusted.has(host);
   if(!allowed){
    if(host==='localhost'||host.endsWith('.localhost')||host.endsWith('.local')||(net.isIP(host)&&!publicAddress(host)))throw Error('已阻止非公网目标');
    opts.lookup=(name,lookupOptions,cb)=>{
     dns.lookup(name,{all:true},(error,rows)=>{
      if(error)return cb(error);
      if(!rows.length||rows.some(r=>!publicAddress(r.address)))return cb(Error('已阻止非公网解析结果'));
      if(lookupOptions?.all)return cb(null,rows);
      const selected=rows.find(r=>!lookupOptions?.family||r.family===lookupOptions.family)||rows[0];
      cb(null,selected.address,selected.family);
     });
    };
   }
   const req=original.call(this,opts,callback);
   if(span){
    // errorMonitor observes response errors without swallowing an unhandled error.
    req.once(errorMonitor,error=>span.error(error));
    req.once('close',()=>span.end());
    req.on('timeout',()=>span.timeout());
    req.once('response',response=>{
     span.headers(response.statusCode);
     response.once(errorMonitor,error=>span.error(error));
     response.once('aborted',()=>span.error({name:'AbortError'}));
     response.once('end',()=>span.end());response.once('close',()=>span.end());
    });
   }
   if(globalThis.rc){
    rc.requests++;
    let ended=false;
    const finish=()=>{if(!ended){ended=true;rc.requests--}};
    req.once('error',finish);req.once('close',finish);
    req.once('response',response=>{response.once('end',finish);response.once('close',finish)});
   }
   return req;
   }catch(error){span?.error(error);throw error}
  };
  mod.get=function(...args){const req=mod.request(...args);req.end();return req};
 }
 syncBuiltinESMExports();
 axios.defaults.timeout=30000;
 configureAxiosLimits(config);
}
