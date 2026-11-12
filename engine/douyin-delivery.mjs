// Route-local delivery policy. Never split, drop, retry, or redirect an image album.
const ERROR_CODES = new Set([
  'AdapterSendTimeout', 'AdapterSendError', 'AdapterSendRejected', 'AdapterMediaError'
]);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const image = value => object(value) && value.type === 'image';

function imagesOnly(content) {
  const rows = Array.isArray(content) ? content : [content];
  return rows.length && rows.every(image) ? rows : null;
}

function albumRows(message, nickname, userId) {
  const direct = imagesOnly(message);
  if (direct) return direct.map(item => ({message: item, nickname, user_id: userId}));
  const nodes = Array.isArray(message) ? message : [message];
  if (!nodes.length || !nodes.every(node => object(node) && node.type === 'node')) return null;
  const result = [];
  for (const node of nodes) {
    const rows = Array.isArray(node.data) ? node.data : [node.data];
    if (!rows.length) return null;
    for (const row of rows) {
      if (!object(row)) return null;
      const content = row.message ?? row.content ?? row.data?.content;
      const pictures = imagesOnly(content);
      // Comments, mixed video/live-photo albums and other forwards keep their original path.
      if (!pictures) return null;
      for (const item of pictures) result.push({
        message: item,
        nickname: row.nickname ?? nickname,
        user_id: row.user_id ?? userId
      });
    }
  }
  return result.length ? result : null;
}

export function createDouyinDelivery({route, send, nickname = 'RConsole', userId = '', maxImages = 50}) {
  const active = route?.app === 'tools' && route?.fnc === 'douyin';
  let failure = null;
  const assertHealthy = () => { if (failure) throw failure; };
  const remember = error => {
    if (!failure) {
      const code = ERROR_CODES.has(error?.code) ? error.code : 'AdapterSendError';
      failure = new Error(code);
      failure.code = code;
      failure.delivery = code === 'AdapterMediaError' ? 'not_sent' : 'unknown';
      if (error?.reason === 'image_node_limit') failure.reason = 'image_node_limit';
    }
    return failure;
  };
  const reply = async (message, ...args) => {
    if (!active) return send(message, ...args);
    assertHealthy();
    const rows = albumRows(message, nickname, userId);
    if (!rows) return send(message, ...args);
    if (rows.length > maxImages) {
      const error = new Error(`单条合并转发最多 ${maxImages} 张图片；本图集未发送。`);
      error.code = 'AdapterMediaError';
      error.reason = 'image_node_limit';
      throw remember(error);
    }
    try {
      return await send({type: 'node', data: rows}, ...args);
    } catch (error) {
      throw remember(error);
    }
  };
  const install = tools => {
    if (!active) return;
    const originalImageLimit = tools.globalImageLimit;
    const originalBatchThreshold = tools.imageBatchThreshold;
    // The upstream batching function accepts 0 as unlimited. The host's existing
    // 50-node ceiling is checked above BEFORE it can silently truncate the list.
    tools.globalImageLimit = 0;
    tools.imageBatchThreshold = 0;
    // Mixed live-photo/video albums still use the user's prior batching policy.
    const processAlbum = tools.processDouyinImageAlbum;
    if (typeof processAlbum === 'function') {
      tools.processDouyinImageAlbum = async function (event, item, ...args) {
        assertHealthy();
        const animated = item?.images?.some(value =>
          value?.video?.play_addr_h264?.uri || value?.video?.play_addr?.uri);
        if (!animated) return processAlbum.call(this, event, item, ...args);
        const imageLimit = this.globalImageLimit;
        const batchThreshold = this.imageBatchThreshold;
        this.globalImageLimit = originalImageLimit;
        this.imageBatchThreshold = originalBatchThreshold;
        try { return await processAlbum.call(this, event, item, ...args); }
        finally {
          this.globalImageLimit = imageLimit;
          this.imageBatchThreshold = batchThreshold;
        }
      };
    }
    for (const name of ['resolveDouyinMusic', 'tryDouyinSsrBackup']) {
      const original = tools[name];
      if (typeof original !== 'function') continue;
      tools[name] = function (...args) {
        assertHealthy();
        return original.apply(this, args);
      };
    }
  };
  return {active, reply, install, assertHealthy};
}
