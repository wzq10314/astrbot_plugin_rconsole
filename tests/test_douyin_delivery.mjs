import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createDouyinDelivery} from '../engine/douyin-delivery.mjs';

const route = {app:'tools',fnc:'douyin'};
const image = n => ({type:'image',file:`https://example.invalid/fixture-${n}.png`});
const rows = n => Array.from({length:n}, (_,i)=>({message:image(i),nickname:'fixture',user_id:'fixture-user'}));
const album = n => ({type:'node',data:rows(n)});
const receipt = {message_id:'fixture-receipt'};
const setup = (send = async()=>receipt, selectedRoute = route) => createDouyinDelivery({route:selectedRoute,send,userId:'fixture-user',nickname:'fixture'});

for (const n of [1,3,12,50]) {
  test(`${n} images remain one complete ordered forward`, async()=>{
    const sent=[];
    const delivery=setup(async message=>{sent.push(message);return receipt;});
    assert.equal(await delivery.reply(album(n)),receipt);
    assert.equal(sent.length,1);
    assert.equal(sent[0].type,'node');
    assert.equal(sent[0].data.length,n);
    assert.deepEqual(sent[0].data.map(row=>row.message.file),rows(n).map(row=>row.message.file));
    delivery.assertHealthy();
  });
}

test('direct static image array becomes one complete forward',async()=>{
  const sent=[];
  const delivery=setup(async message=>{sent.push(message);return receipt;});
  await delivery.reply([image(0),image(1)]);
  assert.equal(sent.length,1);
  assert.deepEqual(sent[0],album(2));
});

test('51 images reject before any send without dropping the last image',async()=>{
  let count=0;
  const delivery=setup(async()=>{count++;return receipt;});
  await assert.rejects(delivery.reply(album(51)), e=>e.code==='AdapterMediaError'&&e.reason==='image_node_limit'&&e.delivery==='not_sent');
  assert.equal(count,0);
  assert.throws(()=>delivery.assertHealthy(), e=>e.code==='AdapterMediaError');
});

for (const code of ['AdapterSendError','AdapterSendTimeout','AdapterSendRejected','AdapterMediaError']) {
  test(`${code} prevents retry, music, SSR, later reply and success`,async()=>{
    let sends=0,music=0,ssr=0;
    const delivery=setup(async()=>{sends++;throw Object.assign(new Error('private diagnostic must not leak'),{code});});
    const tools={globalImageLimit:9,imageBatchThreshold:50,
      resolveDouyinMusic:async()=>{music++;},tryDouyinSsrBackup:async()=>{ssr++;}};
    delivery.install(tools);
    assert.equal(tools.globalImageLimit,0);assert.equal(tools.imageBatchThreshold,0);
    // Simulate the vendor batching wrapper swallowing its first send failure.
    try {await delivery.reply(album(3));} catch {}
    assert.throws(()=>tools.resolveDouyinMusic(), e=>e.code===code);
    assert.throws(()=>tools.tryDouyinSsrBackup(), e=>e.code===code);
    await assert.rejects(delivery.reply(album(3)),e=>e.code===code);
    await assert.rejects(delivery.reply('generic fallback'),e=>e.code===code);
    assert.throws(()=>delivery.assertHealthy(),e=>e.code===code&&e.message===code);
    assert.equal(sends,1);assert.equal(music,0);assert.equal(ssr,0);
  });
}

test('successful album allows the original BGM function with its this and arguments',async()=>{
  const delivery=setup();
  const tools={marker:9,resolveDouyinMusic(a){return [this.marker,a];}};
  delivery.install(tools);
  await delivery.reply(album(2));
  assert.deepEqual(tools.resolveDouyinMusic('fixture'),[9,'fixture']);
});

test('another route keeps its configuration and exact message object',async()=>{
  let sent;
  const delivery=setup(async message=>{sent=message;return receipt;},{app:'tools',fnc:'bili'});
  const tools={globalImageLimit:9,imageBatchThreshold:50};
  delivery.install(tools);
  const original=album(51);
  await delivery.reply(original);
  assert.equal(sent,original);
  assert.deepEqual(tools,{globalImageLimit:9,imageBatchThreshold:50});
});

for (const [name,message] of [
  ['video',{type:'video',file:'fixture.mp4'}],
  ['mixed animated album',{type:'node',data:[...rows(1),{message:{type:'video',file:'fixture.mp4'}}]}],
  ['cover with text',[image(1),'description']],
  ['comment forward',{type:'node',data:[{message:[image(1),'comment text']}]}],
  ['plain text','description'],
]) {
  test(`${name} retains the original send shape`,async()=>{
    let sent;
    const delivery=setup(async value=>{sent=value;return receipt;});
    await delivery.reply(message);
    assert.equal(sent,message);
  });
}

test('nested OneBot content rows normalize without dropping images',async()=>{
  const sent=[];
  const delivery=setup(async value=>{sent.push(value);return receipt;});
  await delivery.reply({type:'node',data:[{data:{content:[image(0),image(1)]}}]});
  assert.equal(sent.length,1);assert.equal(sent[0].data.length,2);
});

test('mixed album processing preserves original limits and restores static policy',async()=>{
  const delivery=setup();
  const seen=[];
  const tools={globalImageLimit:9,imageBatchThreshold:12,
    async processDouyinImageAlbum(e,item,marker){
      seen.push([this.globalImageLimit,this.imageBatchThreshold,marker]);
      if(marker==='fail')throw new Error('fixture');
      return 'ok';
    }};
  delivery.install(tools);
  const mixed={images:[{video:{play_addr:{uri:'fixture-video'}}}]};
  assert.equal(await tools.processDouyinImageAlbum({},mixed,'success'),'ok');
  assert.deepEqual(seen[0],[9,12,'success']);
  assert.equal(tools.imageBatchThreshold,0);
  await assert.rejects(tools.processDouyinImageAlbum({},mixed,'fail'));
  assert.equal(tools.imageBatchThreshold,0);
  await tools.processDouyinImageAlbum({},{images:[{url_list:['fixture']}]},'static');
  assert.deepEqual(seen[2],[0,0,'static']);
});

test('real upstream batch wrapper can swallow its error but not the delivery failure state',async()=>{
  const path=process.env.RCONSOLE_SOURCE_ROOT
    ? `${process.env.RCONSOLE_SOURCE_ROOT}/engine/plugins/rconsole-plugin/utils/yunzai-util.js`
    : new URL('../engine/plugins/rconsole-plugin/utils/yunzai-util.js',import.meta.url);
  const original=fs.readFileSync(path,'utf8');
  const start=original.indexOf('export async function sendImagesInBatches(');
  assert.notEqual(start,-1);
  const selected=original.slice(start)
    .replace('export async function','async function')
    .replace('const { replyWithRetry, isReplySuccess } = await import("./retry.js");',
      'const replyWithRetry=(e,Bot,message)=>e.reply(message); const isReplySuccess=result=>Boolean(result?.message_id);');
  const makeForwardMsg=async data=>({type:'node',data});
  const batch=new Function('Bot','logger',`return (${selected.trim()});`)({makeForwardMsg},{error(){},warn(){},info(){}});
  let sends=0;
  const delivery=setup(async()=>{sends++;throw Object.assign(new Error('fixture'),{code:'AdapterSendTimeout'});});
  const swallowed=await batch({reply:delivery.reply},rows(4),0);
  assert.equal(swallowed.success,false);assert.equal(sends,1);
  assert.throws(()=>delivery.assertHealthy(),e=>e.code==='AdapterSendTimeout');
});

test('worker installs route policy and checks failure before declaring done',()=>{
  const worker=fs.readFileSync(new URL('../engine/worker.mjs',import.meta.url),'utf8');
  assert.match(worker,/e\.reply=douyinDelivery\.reply/);
  assert.match(worker,/douyinDelivery\.install\(tool\)/);
  assert.match(worker,/await diagnostics\.run\('route'[^\n]+\n\s*douyinDelivery\.assertHealthy\(\)/);
  assert.match(worker,/douyinDelivery\.assertHealthy\(\);\s*emit\(\{op:'done'\}\)/);
});
