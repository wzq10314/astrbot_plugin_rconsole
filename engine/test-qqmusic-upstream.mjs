// Offline contract tests for upstream 7a078112. All API/audio operations are doubles.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';
import {
  extractUinFromCookie, qqQualityLabelFromFilename, isQqTrialFilename,
} from './plugins/rconsole-plugin/utils/qqmusic.js';

const toolsSource=fs.readFileSync(new URL('./plugins/rconsole-plugin/apps/tools.js',import.meta.url),'utf8');
const qqSource=fs.readFileSync(new URL('./plugins/rconsole-plugin/utils/qqmusic.js',import.meta.url),'utf8');
const platformSource=fs.readFileSync(new URL('./plugins/rconsole-plugin/utils/music-platform/qq.js',import.meta.url),'utf8');
const methodStart=toolsSource.indexOf('    async qqMusic(e) {');
const methodEnd=toolsSource.indexOf('    // 酷狗音乐',methodStart);
assert.ok(methodStart>=0&&methodEnd>methodStart);
const method=toolsSource.slice(methodStart,methodEnd);
const quiet=new Proxy({}, {get:()=>()=>{}});

function handlerFixture(result,cookie='',temporaryUrl='') {
  const sent=[],cards=[],downloads=[],uploads=[];
  const env={
    logger:quiet,console:quiet,RESOLVE_CONTROLLER_NAME_ENUM:{qqMusic:'qqMusic'},
    cleanFilename:v=>v,resolveQqShareLink:async()=>result,
    qqQualityLabelFromFilename,isQqTrialFilename,
    NeteaseMusicInfo:class {async getData(data){cards.push(data);return data;}},
    puppeteer:{screenshot:async()=>({kind:'card'})},
    downloadAudio:async(...args)=>{downloads.push(args);return '/fixture/audio.mp3';},
    checkAndRemoveFile:async()=>{},segment:{record:value=>({kind:'record',value})},
  };
  const handler=vm.runInNewContext('({'+method+'}).qqMusic',env,{timeout:1000});
  const self={qqMusicCookie:cookie,qqMusicAudioQuality:'auto',isSendVocal:false,
    isEnableResolve:async()=>true,musicTempApi:async()=>temporaryUrl,
    getCurDownloadPath:()=>'/fixture/',uploadGroupFile:async(...args)=>uploads.push(args)};
  const event={msg:'https://y.qq.com/n/ryqq/songDetail/fixtureMID',reply:async value=>sent.push(value)};
  return {run:()=>handler.call(self,event),sent,cards,downloads,uploads};
}

for (const [filename,label] of [
  ['O400song.ogg','低码率OGG'],['M500song.mp3','128K'],['M800song.mp3','320K'],
  ['C400song.m4a','M4A'],['RS02song.mp3','试听片段'],[' rs02song.mp3 ','试听片段'],
]) test('shared quality label '+JSON.stringify(filename),()=>assert.equal(qqQualityLabelFromFilename(filename),label));

test('unknown and null filenames have no invented quality',()=>{
  for(const value of ['unknown.mp3','',null,undefined]) assert.equal(qqQualityLabelFromFilename(value),'');
});
test('RS02 trial detection is trimmed and case insensitive',()=>{
  for(const value of ['RS02song.mp3',' rs02song.mp3 ']) assert.equal(isQqTrialFilename(value),true);
  for(const value of ['M800song.mp3','xRS02song.mp3','',null]) assert.equal(isQqTrialFilename(value),false);
});
test('configured expired cookie is not mislabeled unconfigured',async()=>{
  const f=handlerFixture({url:'',warnings:['业务码 1000，未登录']},'fixture-cookie-not-real');
  assert.equal(await f.run(),true);assert.equal(f.sent.length,1);
  assert.match(f.sent[0],/Cookie 已失效/);assert.doesNotMatch(f.sent[0],/^未配置/);
  assert.equal(f.downloads.length,0);
});
test('empty cookie has the explicit missing configuration message',async()=>{
  const f=handlerFixture({url:'',warnings:['业务码 1000，未登录']},'  ');
  await f.run();assert.match(f.sent[0],/^未配置 QQ 音乐 Cookie/);assert.equal(f.downloads.length,0);
});
test('104003 does not assert overseas IP as the only cause',async()=>{
  const f=handlerFixture({url:'',warnings:['104003']},'fixture-cookie-not-real');
  await f.run();assert.match(f.sent[0],/地区受限/);assert.match(f.sent[0],/会员/);assert.match(f.sent[0],/版权/);
  assert.doesNotMatch(f.sent[0],/海外出口限制是主因|Cookie 已失效/);
});
test('RS02 share explicitly warns once and labels the card',async()=>{
  const f=handlerFixture({url:'https://fixture.invalid/audio.mp3',filename:'RS02song.mp3',title:'Fixture'});
  await f.run();assert.equal(f.sent.filter(x=>typeof x==='string'&&x.includes('试听片段')).length,1);
  assert.equal(f.cards.length,1);assert.equal(f.cards[0].size,'试听片段');assert.equal(f.downloads.length,1);assert.equal(f.uploads.length,1);
});
test('full quality share is labeled without a false trial warning',async()=>{
  const f=handlerFixture({url:'https://fixture.invalid/audio.mp3',filename:'M800song.mp3',title:'Fixture'});
  await f.run();assert.equal(f.sent.filter(x=>typeof x==='string'&&x.includes('试听片段')).length,0);
  assert.equal(f.cards[0].size,'320K');assert.equal(f.uploads.length,1);
});
test('unknown filename is not labeled trial or high quality',async()=>{
  const f=handlerFixture({url:'https://fixture.invalid/audio',filename:'unknown',title:'Fixture'});
  await f.run();assert.equal(f.cards[0].size,'');assert.equal(f.sent.filter(x=>typeof x==='string').length,0);
});

function playUrlFixture(response) {
  const start=qqSource.indexOf('export async function getQqPlayUrl(');
  const end=qqSource.indexOf('// 音质 →',start);
  assert.ok(start>=0&&end>start);
  const code=qqSource.slice(start,end).replace('export async function','async function');
  return vm.runInNewContext(code+'\ngetQqPlayUrl',{
    extractUinFromCookie,DEFAULT_QDESC:'lq96kOgg',GUID:'fixture-guid',buildComm:uin=>({uin}),
    musicsCall:async()=>({json:response}),buildPlayUrl:info=>info.purl||'',
  },{timeout:1000});
}
test('numeric and string business 1000 both describe expiry or absence',async()=>{
  for(const code of [1000,'1000']) {
    const result=await playUrlFixture({req_1:{code}})('fixtureMID');
    assert.equal(result.url,'');assert.equal(result.result,-2);assert.match(result.error,/未配置或已失效/);
  }
});
test('non-login business errors are not mislabeled cookie expiry',async()=>{
  const result=await playUrlFixture({req_1:{code:104003}})('fixtureMID');
  assert.match(result.error,/104003/);assert.doesNotMatch(result.error,/已失效/);
});
test('successful string zero is still a successful play result',async()=>{
  const result=await playUrlFixture({req_1:{code:'0',data:{midurlinfo:[{purl:'fixture.mp3',result:'0',filename:'M800fixture.mp3'}]}}})('fixtureMID');
  assert.equal(result.result,0);assert.equal(result.url,'fixture.mp3');assert.equal(result.filename,'M800fixture.mp3');
});
test('point-song adapter uses the same RS02 quality mapping',async()=>{
  let code=platformSource.replace(/import\s*\{[\s\S]*?\}\s*from\s*"\.\.\/qqmusic\.js";/,'')
    .replace(/import\s*\{[^}]*\}\s*from\s*"\.\/helpers\.js";/,'').replace('export function createQqPlatform','function createQqPlatform');
  const create=vm.runInNewContext(code+'\ncreateQqPlatform',{
    normalizeQqImage:x=>x||'def',qqQualityLabelFromFilename,
    pickQqPlayUrl:async()=>({url:'https://fixture.invalid/audio.mp3',filename:'RS02fixture.mp3'}),
    createEmptyPlayResult:x=>x,createSongItem:x=>x,
  },{timeout:1000});
  const result=await create().resolve({id:'fixtureMID',songName:'Fixture'});
  assert.equal(result.qualityLabel,'试听片段');assert.ok(result.tags.includes('试听片段'));
});
test('all changed modules retain safe process import and exact shared mapping',()=>{
  assert.match(qqSource,/import \{ spawn \} from "\.\.\/\.\.\/\.\.\/safe-process\.mjs"/);
  assert.match(toolsSource,/import \{ exec, execSync \} from "\.\.\/\.\.\/\.\.\/safe-process\.mjs"/);
  assert.match(platformSource,/qqQualityLabelFromFilename\(picked\?\.filename\)/);
  assert.doesNotMatch(platformSource,/function qualityFromFilename/);
  assert.match(toolsSource,/await pipeline\(res\.data, fs\.createWriteStream\(target\)\)/);
});
