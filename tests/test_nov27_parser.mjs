import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDouyinDelivery} from '../engine/douyin-delivery.mjs';
import {douyinShareCode, publicShareTarget, resolvePublicDouyinShare, parsePublicArticle,
    fetchPublicArticle, fetchPublicShareMedia, sendPublicArticle, sendXhsDescription}
    from '../engine/plugins/rconsole-plugin/utils/public-share.js';

const id='1234567890123456789';
const item={awemeId:id, articleInfo:{articleTitle:'测试标题', articleContent:'公开正文'}, authorInfo:{nickname:'测试作者'}};
const view=(...chunks)=>chunks.map(s=>`<script>self.__pace_f.push([1,${JSON.stringify(s)}])</script>`).join('');
const page=(obj=item)=>view(`0:${JSON.stringify({aweme:{detail:obj}})}\n`);
const http=(data,status=200)=>({status,data,headers:{'content-type':'text/html; charset=utf-8'}});
const schema=(schema, share_scene='')=>({status_code:0,data:{schema,share_scene}});
const route={app:'tools',fnc:'douyin'};
const image=file=>({type:'image',file});
const makeForward=async rows=>({type:'node',data:rows});
const ok={message_id:123};

test('locally recognized contextual share markers only',()=>{
    assert.equal(douyinShareCode('抖音分享 ##Abcd123##'),'##Abcd123##');
    assert.equal(douyinShareCode('ˇˇ123456※※'),'ˇˇ123456※※');
    assert.equal(douyinShareCode('普通消息 ##Abcd123##'),'');
    assert.equal(douyinShareCode(`抖音 ##${'a'.repeat(129)}##`),'');
    assert.equal(douyinShareCode(`抖音 ${'x'.repeat(500)} ##Abcd123##`),'');
});
test('normalize only first-party public post destinations',()=>{
    assert.deepEqual(publicShareTarget(schema(`aweme://detail/?item_id=${id}`,'long_article')),
        {id,type:'article',url:`https://www.douyin.com/article/${id}`});
    for(const bad of [`https://evil.invalid/note/${id}`,`https://www.douyin.com.evil.invalid/note/${id}`,
        `https://any@www.douyin.com/note/${id}`,`https://www.douyin.com:444/note/${id}`,
        `aweme://live/?room_id=${id}`,`aweme://detail/?id=${id}&room_id=123`,`aweme://profile/${id}`]) {
        assert.equal(publicShareTarget(schema(bad)),null);
    }
    assert.equal(publicShareTarget(schema(`aweme://note/${id}`,'friend_story')),null);
});
test('carrier adapter uses fixed public host, bounded request, no auth and no redirects',async()=>{
    const seen=[];
    const result=await resolvePublicDouyinShare('抖音 ##Abcd123##',async(url,options)=>{
        seen.push(options.params.carrier_type);
        assert.equal(new URL(url).hostname,'aweme.snssdk.com');
        assert.equal(options.maxRedirects,0);
        assert.deepEqual(options.headers,{Accept:'application/json'});
        assert.equal(options.params.code_info,'##Abcd123##');
        return {status:200,data:seen.length===1?{status_code:1}:schema(`aweme://note/${id}`)};
    });
    assert.deepEqual(seen,[3,4]);assert.equal(result.type,'note');
});
for(const [status,data] of [[401,{}],[403,{}],[429,{}],[302,{}],[200,{status_code:403}],
    [200,{status_code:1122,status_msg:'请登录'}],[200,schema(`aweme://note/${id}`,'private_story')]]) {
    test(`access denial stops carrier after one request: ${status}/${data.status_code ?? ''}/${data.data?.share_scene ?? ''}`,async()=>{
        let calls=0;let result=await resolvePublicDouyinShare('抖音 ##Abcd123##',async()=>{calls++;return {status,data};});
        assert.equal(calls,1);assert.deepEqual(result,{unavailable:true});
    });
}
test('public article parses exact public identifier and ignores recommendations',()=>{
    assert.deepEqual(parsePublicArticle(page(),id),{title:'测试标题',author:'测试作者',content:[{text:'公开正文'}]});
    assert.equal(parsePublicArticle(page({...item,awemeId:'9999999999999999999'}),id),null);
    for(const flags of [{isPrivate:true},{is_story:true},{status:{privateStatus:1}},{visibility:'friends'}])
        assert.equal(parsePublicArticle(page({...item,...flags}),id),null);
});
test('article UTF-8 length-delimited text reference resolves across chunks',()=>{
    const content='你好🕹，本文连贯';
    const chunks=[`0:${JSON.stringify({...item,articleInfo:{...item.articleInfo,articleContent:'$b'}})}\n`,
        `b:T${Buffer.byteLength(content).toString(16)},你好🕹`,'，本文连贯\n1:[]'];
    assert.deepEqual(parsePublicArticle(view(...chunks),id)?.content,[{text:content}]);
});
test('public article approved image URLs only, preserves ordering',()=>{
    const articleInfo={...item.articleInfo,articleContent:'开头\n![a](https://a.douyinpic.com/i.jpg)\n![b](https://a.douyinpic.com.evil.invalid/i.jpg)\n结末'};
    assert.deepEqual(parsePublicArticle(page({...item,articleInfo}),id).content,[{text:'开头'},
        {image:'https://a.douyinpic.com/i.jpg'},{text:'[外部图片，请打开原文查看]'},{text:'结末'}]);
});
test('bounded article page/sends over-limit do not split or truncate',async()=>{
    const html=page({...item,articleInfo:{articleContent:'![p](https://a.douyinpic.com/i.jpg)\n'.repeat(51)}});
    assert.equal(parsePublicArticle(html,id),null);
    assert.equal(parsePublicArticle('x'.repeat(4*1024*1024+1),id),null);
    const e={reply:async()=>assert.fail('over-limit content must not send')};
    assert.equal(await sendPublicArticle({content:Array(51).fill({text:'a'})},e,{makeForward,image}),false);
});
test('article request is anonymous fixed-host HTML, no rerouting after denial',async()=>{
    let requests=0;
    const denied=await fetchPublicArticle(id,async(url,opts)=>{
        requests++;assert.equal(url,`https://www.douyin.com/note/${id}`);
        assert.deepEqual(opts.headers,{Accept:'text/html'});assert.equal(opts.maxRedirects,0);
        return http(page(),403);
    });
    assert.equal(requests,1);assert.equal(denied,null);
    assert.equal(await fetchPublicArticle('invalid',()=>assert.fail('no request')),null);
    assert.deepEqual(await fetchPublicArticle(id,async()=>http(page())),parsePublicArticle(page(),id));
});
test('public video and complete static album use allowed content only',async()=>{
    const router=data=>`<script>window._ROUTER_DATA=JSON.parse(${JSON.stringify(JSON.stringify({entry:data}))});</script>`;
    const urls=['https://a.douyinpic.com/1.jpg','https://a.douyinpic.com/2.jpg'];
    const data={aweme_id:id,images:urls.map(url=>({url_list:[url]}))};
    const target={id,type:'note'};
    const album=await fetchPublicShareMedia(target,async(url,opts)=>{
        assert.equal(url,`https://www.iesdouyin.com/share/note/${id}/`);assert.equal(opts.maxRedirects,0);
        return http(router(data));
    });
    assert.deepEqual(album.images,urls);
    assert.equal(await fetchPublicShareMedia(target,async()=>http(router({...data,is_24_story:true}))),null);
    assert.equal(await fetchPublicShareMedia(target,async()=>http(router({...data,images:[...data.images,{url_list:['https://evil.invalid/test.jpg']}]}))),null);
    const video=await fetchPublicShareMedia({id,type:'video'},async()=>http(router({aweme_id:id,video:{duration:12345,
        play_addr:{url_list:['https://v.douyinvod.com/test.mp4']}}})));
    assert.equal(video.videoUrl,'https://v.douyinvod.com/test.mp4');assert.equal(video.durationSeconds,12);
});
test('one article forward preserves inline images and text, failure not repeated',async()=>{
    const content=[{text:'开始'},{image:'https://a.douyinpic.com/i.jpg'},{text:'结末'}];
    const calls=[];
    const delivery=createDouyinDelivery({route,send:async msg=>{calls.push(msg);return calls.length===1?ok:{}}});
    const event={reply:delivery.reply,user_id:'1',sender:{card:'测试'}};
    await assert.rejects(sendPublicArticle({content,title:'文'},event,{makeForward,image}),{code:'AdapterSendError'});
    assert.equal(calls.length,2);assert.deepEqual(calls[1].data.map(row=>row.message),['开始',image(content[1].image),'结末']);
});
test('XHS long text sends header, then one confirmed forward; no duplicated preview',async()=>{
    const message=[];const e={reply:async x=>{message.push(x);return ok;}};
    const args={header:'识别',description:'甲'.repeat(1700),makeForward,textRows:(_e,rows)=>rows};
    await sendXhsDescription(e,args);
    assert.equal(message[0],'识别');assert.equal(message.length,2);
    assert.equal(message[1].data.join(''),args.description);
    message.length=0;
    const failed={reply:async x=>{message.push(x);return {};}};
    await assert.rejects(sendXhsDescription(failed,args),{code:'AdapterSendError'});assert.equal(message.length,1);
});
test('route inventory handles article and public codes while only matching expected patterns',()=>{
    const list=JSON.parse(readFileSync(new URL('../engine/routes.json',import.meta.url),'utf8'));
    const reg=new RegExp(list.find(x=>x.app==='tools'&&x.fnc==='douyin').reg);
    for(const hit of [`https://m.douyin.com/share/article/${id}`,`https://www.douyin.com/article/${id}`,'抖音 ##Abcd123##','ˇˇ123456※※','https://v.douyin.com/fixture'])assert.match(hit,reg);
    assert.doesNotMatch('普通消息 ##Abcd123##',reg);
});
