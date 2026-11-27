// Public Douyin share compatibility derived from upstream cedc79ff.
// No logged-in cookie, app impersonation, remote regex, or 401/403 fallback.
const CARRIER_URL = 'https://aweme.snssdk.com/aweme/share/carrier/parse/';
const WEB = 'https://www.douyin.com';
const BOUND = 50;
const ARTICLE_PAGE_BYTES = 4 * 1024 * 1024;
const ARTICLE_TEXT_BYTES = 100_000;
const ID = /^[1-9][0-9]{5,24}$/;
const TOKEN = /ˇˇ([^\sˇ※]{6,128})※※|##([A-Za-z0-9_+/=-]{6,128})##|%%([A-Za-z0-9_+/=-]{6,128})%%|\$\$([A-Za-z0-9_+/=-]{6,128})\$\$|[￥¥]([A-Za-z0-9_+/=-]{6,128})[￥¥]|ωω([^\sω]{6,128})ωω|ΔΔ([^\sΔ]{6,128})ΔΔ|€([^\s€]{6,128})€/gu;

export function douyinShareCode(text) {
    const source = String(text ?? '').slice(0, 500);
    if (!/抖音|[Dd]ou音|ˇˇ/.test(source)) return '';
    return [...source.matchAll(TOKEN)][0]?.[0] || '';
}

export function publicShareTarget(data) {
    if (!data || data.status_code !== 0 || !data.data) return null;
    const { schema, share_scene: scene = '' } = data.data;
    if (typeof schema !== 'string' || schema.length > 2048 || typeof scene !== 'string' ||
        /private|friend|story|daily|直播|私密|好友|日常/i.test(scene)) return null;
    let url;
    try { url = new URL(schema); } catch { return null; }
    if (url.username || url.password || url.port) return null;
    const isWeb = url.protocol === 'https:' && ['www.douyin.com', 'm.douyin.com'].includes(url.hostname);
    const isSchema = url.protocol === 'aweme:' && /^(detail|video|note|article|slides)$/.test(url.hostname);
    if ((!isWeb && !isSchema) || ['room_id', 'web_rid', 'sec_uid', 'uid'].some(key => url.searchParams.has(key))) return null;
    const path = url.pathname.match(/^\/(?:share\/)?(video|note|article|slides)\/([0-9]+)\/?$/);
    const identifier = path?.[2] || (isSchema && (url.searchParams.get('item_id') || url.searchParams.get('aweme_id') || url.searchParams.get('id') || url.pathname.match(/^\/([0-9]+)\/?$/)?.[1]));
    if (!ID.test(identifier || '')) return null;
    const kind = path?.[1] || url.hostname;
    const type = kind === 'article' || scene === 'long_article' ? 'article' :
        (kind === 'note' || kind === 'slides' || /note|image/i.test(scene) ? 'note' : 'video');
    return { id: identifier, type, url: `${WEB}/${type}/${identifier}` };
}

export async function resolvePublicDouyinShare(text, get) {
    const code = douyinShareCode(text);
    if (!code) return null;
    for (const type of [3, 4, 5, 6]) {
        let response;
        try {
            response = await get(CARRIER_URL, {
                params: { aid: 1128, carrier_type: type, code_info: code, source_from: '' },
                headers: { Accept: 'application/json' }, timeout: 2400,
                maxRedirects: 0, maxContentLength: 128 * 1024, validateStatus: () => true,
            });
        } catch { break; }
        // Do not retry access/rate limits or redirect to any other API.
        if (response?.status !== 200) break;
        if ([401, 403, 429].includes(Number(response.data?.status_code)) ||
            /登录|权限|风控|限流|captcha|forbidden|unauthori[sz]ed/i.test(String(response.data?.status_msg || ''))) break;
        const target = publicShareTarget(response.data);
        if (target) return target;
        // A resolved but unsupported/private destination must not be probed further.
        if (response.data?.status_code === 0 && response.data?.data?.schema) break;
    }
    return { unavailable: true };
}

function douyinAssetUrl(raw, video = false) {
    if (typeof raw !== 'string' || raw.length > 4096) return '';
    let url;
    try { url = new URL(raw.startsWith('//') ? 'https:' + raw : raw); } catch { return ''; }
    const domains = ['douyinpic.com', 'douyincdn.com', 'byteimg.com', 'ibytedtos.com'];
    if (video) domains.push('douyinvod.com', 'bytecdn.cn', 'snssdk.com');
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        !domains.some(item => url.hostname === item || url.hostname.endsWith('.' + item))) return '';
    return url.href;
}

function jsonStringAt(text, offset) {
    let escape = false;
    for (let i = offset + 1; i < text.length; i++) {
        const char = text[i];
        if (escape) { escape = false; continue; }
        if (char === '\\') { escape = true; continue; }
        if (char === '"') {
            try { return { value: JSON.parse(text.slice(offset, i + 1)), end: i + 1 }; } catch { return null; }
        }
    }
    return null;
}

function pageChunks(html) {
    const chunks = [];
    const markers = /__pace_f\.push\(\[\s*[0-9]+\s*,\s*"/g;
    for (let match; chunks.length < 256 && (match = markers.exec(html)); ) {
        const token = jsonStringAt(html, markers.lastIndex - 1);
        if (!token) break;
        markers.lastIndex = token.end;
        if (typeof token.value === 'string') chunks.push(token.value);
    }
    return chunks;
}

function exactDetail(source, itemId, select) {
    // Parse only the JSON object bearing the requested public identifier; never
    // fall back to a different article from the page's recommendation feed.
    const find = /"(?:awemeId|aweme_id)"\s*:\s*"?([0-9]{6,25})"?(?=\s*[,}])/g;
    const indices = new Set([...source.matchAll(find)].filter(match => match[1] === itemId).slice(0, 12).map(match => match.index));
    if (!indices.size) return null;
    const stack = [];
    let quote = false, escape = false;
    for (let i = 0; i < source.length; i++) {
        const char = source[i];
        if (quote) {
            if (escape) escape = false;
            else if (char === '\\') escape = true;
            else if (char === '"') quote = false;
            continue;
        }
        if (char === '"') {
            if (indices.has(i) && stack.length) stack.at(-1).match = true;
            quote = true;
        } else if (char === '{') stack.push({ start: i, match: false });
        else if (char === '}' && stack.length) {
            const brace = stack.pop();
            if (!brace.match || i - brace.start > 1024 * 1024) continue;
            try {
                const item = JSON.parse(source.slice(brace.start, i + 1));
                if (String(item.awemeId ?? item.aweme_id) !== itemId || !isPublic(item)) continue;
                const result = select(item);
                if (result) return result;
            } catch { /* Ignore invalid or unrelated literal. */ }
        }
    }
    return null;
}

function isPublic(item) {
    const status = item.status || {};
    const visibility = String(item.visibility ?? status.visibility ?? '').toLowerCase();
    const restricted = value => value !== undefined && value !== null && value !== false && value !== '' && Number(value) !== 0;
    return !['private', 'friends', 'friend', 'restricted', 'deleted'].includes(visibility) &&
        ![item.is_private, item.isPrivate, status.is_private, status.isPrivate, status.private_status,
            status.privateStatus, status.is_delete, status.isDelete,
            item.is_story, item.isStory, item.is_24_story, item.is_25_story, item.story_ttl, item.storyTtl,
            item.private_status].some(restricted);
}

function flightText(source, value) {
    if (value && typeof value === 'object') value = value.markdown || value.content || value.text;
    if (typeof value !== 'string') return '';
    if (/^\$[0-9a-z]{1,16}$/i.test(value)) {
        const marker = new RegExp(`(?:^|\\r?\\n)${value.slice(1)}:T([0-9a-f]{1,8}),`, 'i').exec(source);
        if (!marker) return '';
        const length = Number.parseInt(marker[1], 16);
        if (!length || length > ARTICLE_TEXT_BYTES) return '';
        const payload = Buffer.from(source.slice(marker.index + marker[0].length), 'utf8');
        if (payload.length < length) return '';
        try { value = new TextDecoder('utf-8', { fatal: true }).decode(payload.subarray(0, length)); }
        catch { return ''; }
    } else if (value.startsWith('$')) return '';
    if (value.trimStart().startsWith('{')) {
        try { const body = JSON.parse(value); value = body.markdown || body.content || body.text || ''; }
        catch { /* Literal text. */ }
    }
    return typeof value === 'string' && Buffer.byteLength(value) <= ARTICLE_TEXT_BYTES ? value : '';
}

export function paragraphChunks(text, size = 1500) {
    if (!Number.isInteger(size) || size < 1 || size > 3000) throw new TypeError('invalid text chunk limit');
    const chars = Array.from(text);
    const output = [];
    for (let index = 0; index < chars.length; index += size) output.push(chars.slice(index, index + size).join(''));
    return output;
}

function articleSegments(text) {
    const parts = [];
    const pictures = /!\[[^\]\n]{0,256}\]\(((?:https:)?\/\/[^\s)]+)(?:\s+[^)\n]*)?\)/g;
    let end = 0;
    const appendText = source => {
        const value = source.replace(/\r\n/g, '\n').replace(/<br\s*\/?>/gi, '\n').trim();
        if (value) parts.push(...paragraphChunks(value).map(text => ({ text })));
    };
    for (const match of text.matchAll(pictures)) {
        appendText(text.slice(end, match.index));
        const image = douyinAssetUrl(match[1]);
        // Keep visible context, never download unapproved article embeds.
        parts.push(image ? { image } : { text: '[外部图片，请打开原文查看]' });
        end = match.index + match[0].length;
        if (parts.length > BOUND) return null;
    }
    appendText(text.slice(end));
    return parts.length && parts.length <= BOUND ? parts : null;
}

export function parsePublicArticle(html, id) {
    if (!ID.test(id) || typeof html !== 'string' || Buffer.byteLength(html) > ARTICLE_PAGE_BYTES) return null;
    const chunks = pageChunks(html);
    const joined = chunks.join('');
    const select = item => {
        const article = item?.articleInfo ?? item?.article_info;
        const text = flightText(joined, article?.articleContent ?? article?.article_content);
        const content = articleSegments(text);
        return content ? { title: String(article.articleTitle ?? article.article_title ?? item.desc ?? '').slice(0, 200),
            author: String(item.authorInfo?.nickname ?? item.author?.nickname ?? '').slice(0, 80), content } : null;
    };
    for (const source of [...chunks, joined]) {
        const result = exactDetail(source, id, select);
        if (result) return result;
    }
    return null;
}

async function publicPage(url, get) {
    try {
        const result = await get(url, { headers: { Accept: 'text/html' }, timeout: 8500,
            maxRedirects: 0, maxContentLength: ARTICLE_PAGE_BYTES, responseType: 'text',
            validateStatus: () => true });
        if (result?.status !== 200 || !/^text\/html\b/i.test(result.headers?.['content-type'] || '')) return '';
        return typeof result.data === 'string' && Buffer.byteLength(result.data) <= ARTICLE_PAGE_BYTES ? result.data : '';
    } catch { return ''; }
}

export async function fetchPublicArticle(id, get) {
    if (!ID.test(id)) return null;
    return parsePublicArticle(await publicPage(`${WEB}/note/${id}`, get), id);
}

export async function fetchPublicShareMedia(target, get) {
    if (!target || !['video', 'note'].includes(target.type) || !ID.test(target.id)) return null;
    const page = await publicPage(`https://www.iesdouyin.com/share/${target.type}/${target.id}/`, get);
    let json = page.slice(page.indexOf('window._ROUTER_DATA'));
    if (!json.startsWith('window._ROUTER_DATA')) return null;
    json = json.slice(json.indexOf('=') + 1).trimStart();
    if (json.startsWith('JSON.parse(') && json[11] === '"') json = jsonStringAt(json, 11)?.value || '';
    return exactDetail(json, target.id, item => {
        const title = String(item.desc ?? '').slice(0, 1500);
        if (Array.isArray(item.images) && item.images.length) {
            if (item.images.length > BOUND || item.images.some(image => image?.video)) return null;
            const images = item.images.map(image => (image?.url_list || image?.urlList || []).map(url => douyinAssetUrl(url)).find(Boolean));
            return images.every(Boolean) ? { item, images, title } : null;
        }
        const video = item.video;
        const urls = video?.play_addr?.url_list ?? video?.play_addr?.urlList;
        const videoUrl = Array.isArray(urls) ? urls.map(url => douyinAssetUrl(url, true)).find(Boolean) : '';
        const duration = Number(video?.duration ?? item.duration);
        if (!videoUrl || !Number.isFinite(duration) || duration < 1000) return null;
        return { item, title, videoUrl, durationSeconds: Math.trunc(duration / 1000),
            coverUrl: douyinAssetUrl(video?.cover?.url_list?.[0]) };
    });
}

export function confirmedReply(result) {
    if (!result?.message_id && result?.rconsole_official_sent !== true) {
        const error = Error('AdapterSendError'); error.code = 'AdapterSendError'; throw error;
    }
}

export async function sendPublicArticle(article, event, { prefix = '', makeForward, image }) {
    if (!Array.isArray(article?.content) || !article.content.length || article.content.length > BOUND) return false;
    confirmedReply(await event.reply(`${prefix}识别：抖音长图文${article.author ? `，作者：${article.author}` : ''}${article.title ? `\n标题：${article.title}` : ''}`));
    const rows = article.content.map(part => ({ message: part.image ? image(part.image) : part.text,
        nickname: event.sender?.card || event.user_id, user_id: event.user_id }));
    confirmedReply(await event.reply(await makeForward(rows)));
    return true;
}

export async function sendXhsDescription(event, { header, description, prefix = [], limit = 78, makeForward, textRows }) {
    const descriptionText = String(description ?? '');
    if (descriptionText.length <= limit) {
        const message = [...prefix, `${header}\n${descriptionText}`];
        confirmedReply(await event.reply(message.length === 1 ? message[0] : message));
        return;
    }
    if (descriptionText.length > 75_000) throw Error('MediaPreparationError');
    const chunks = paragraphChunks(descriptionText);
    const message = [...prefix, header];
    confirmedReply(await event.reply(message.length === 1 ? message[0] : message));
    confirmedReply(await event.reply(await makeForward(textRows(event, chunks))));
}
