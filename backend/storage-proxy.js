const { createHash, createHmac } = require('crypto');
const { lookup } = require('dns');
const { BlockList, isIP } = require('net');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { Agent } = require('undici');

const privateIpv4 = new BlockList();
for (const [address, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) {
  privateIpv4.addSubnet(address, prefix);
}
const globalIpv6 = new BlockList();
globalIpv6.addSubnet('2000::', 3, 'ipv6');
const tunnelIpv6 = new BlockList();
tunnelIpv6.addSubnet('2001::', 32, 'ipv6');
tunnelIpv6.addSubnet('2002::', 16, 'ipv6');
const relayResponseHeaders = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "sandbox; default-src 'none'",
  'X-Content-Type-Options': 'nosniff',
};

/** 检查 DNS 地址，输入数字 IP 与地址族，返回是否可作为默认中转目的地。 */
function publicAddress(address, family) {
  return family === 4 ? !privateIpv4.check(address, 'ipv4') : family === 6 && globalIpv6.check(address, 'ipv6') && !tunnelIpv6.check(address, 'ipv6');
}

const publicDispatcher = new Agent({
  connect: {
    /** 在建立连接时过滤 DNS 结果，输入域名与解析选项，输出本次连接可使用的公网地址。 */
    lookup(hostname, options, callback) {
      lookup(hostname, { ...options, all: true }, (error, addresses) => {
        if (error) return callback(error);
        const permitted = addresses.filter(({ address, family }) => publicAddress(address, family));
        if (!permitted.length) return callback(new Error('Configure FLYREQ_PRIVATE_RELAY_ORIGINS to access a private endpoint'));
        if (options.all) return callback(null, permitted);
        callback(null, permitted[0].address, permitted[0].family);
      });
    },
  },
});

/** 为出站请求选择连接策略，输入已校验的 URL，返回公网代理或已明确配置的私网连接。 */
function relayDispatcher(target) {
  const privateOrigins = (process.env.FLYREQ_PRIVATE_RELAY_ORIGINS || '').split(',').map(value => value.trim());
  if (privateOrigins.includes(target.origin)) return undefined;
  const hostname = target.hostname.replace(/^\[|\]$/g, '');
  const family = isIP(hostname);
  if (family && !publicAddress(hostname, family)) throw new Error('Configure FLYREQ_PRIVATE_RELAY_ORIGINS to access a private endpoint');
  return publicDispatcher;
}

/** 计算十六进制摘要，输入字符串，返回 SHA-256。 */
function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

/** 计算签名链，输入密钥和消息，返回二进制 HMAC。 */
function hmac(key, value) {
  return createHmac('sha256', key).update(value).digest();
}

/** 对 S3 上传签名，输入目标 URL、凭据与请求头，返回 AWS v4 授权头。 */
function signS3(url, options, headers) {
  const date = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = date.slice(0, 8);
  const region = options.region || 'us-east-1';
  const scope = `${day}/${region}/s3/aws4_request`;
  headers['x-amz-date'] = date;
  headers['x-amz-content-sha256'] = 'UNSIGNED-PAYLOAD';
  const names = ['host', 'x-amz-content-sha256', 'x-amz-date'];
  const canonicalHeaders = `host:${url.host}\nx-amz-content-sha256:UNSIGNED-PAYLOAD\nx-amz-date:${date}\n`;
  const canonical = ['PUT', url.pathname, '', canonicalHeaders, names.join(';'), 'UNSIGNED-PAYLOAD'].join('\n');
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${options.secretAccessKey}`, day), region), 's3'), 'aws4_request');
  const signature = createHmac('sha256', signingKey).update(`AWS4-HMAC-SHA256\n${date}\n${scope}\n${sha256(canonical)}`).digest('hex');
  headers.Authorization = `AWS4-HMAC-SHA256 Credential=${options.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`;
}

/** 限制传输体积，输入最大字节数，返回超限即失败的透明数据流。 */
function limitStream(maxBytes) {
  let bytes = 0;
  return new Transform({
    /** 累计输入分片大小，输入字节块，输出同一块或超限错误。 */
    transform(chunk, encoding, callback) {
      bytes += chunk.length;
      callback(bytes > maxBytes ? new Error('Storage transfer exceeds configured size limit') : null, chunk);
    },
  });
}

/** 中转 WebDAV 和 S3 存储请求，输入 HTTP 请求和响应，返回传输完成状态，不落盘保存凭据。 */
async function proxyStorage(req, res) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(1000, Number(process.env.STORAGE_TRANSFER_TIMEOUT_MS) || 300000));
  const maxBytes = Math.max(1, Number(process.env.STORAGE_TRANSFER_MAX_BYTES) || 536870912);
  /** 浏览器离开时终止远端传输，无输入，返回取消状态。 */
  const abort = () => { if (!res.writableFinished) controller.abort(); };
  req.on('aborted', abort);
  res.on('close', abort);
  try {
    const options = JSON.parse(Buffer.from(String(req.headers['x-flyreq-storage'] || ''), 'base64url').toString('utf8'));
    const target = new URL(options.url);
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password || target.hash) throw new Error('Invalid storage URL');
    const headers = {};
    let method = options.method;
    if (options.kind === 'webdav') {
      if (!['GET', 'PUT', 'PROPFIND', 'MKCOL', 'HEAD'].includes(method)) throw new Error('Invalid WebDAV method');
      if (options.username || options.password) headers.Authorization = `Basic ${Buffer.from(`${options.username || ''}:${options.password || ''}`).toString('base64')}`;
      if (method === 'PROPFIND') headers.Depth = '1';
      if (options.ifMatch) headers['If-Match'] = options.ifMatch;
      if (options.ifNoneMatch === '*') headers['If-None-Match'] = '*';
    } else if (options.kind === 's3') {
      if (!options.accessKeyId || !options.secretAccessKey || target.search) throw new Error('Invalid S3 configuration');
      method = 'PUT';
      signS3(target, options, headers);
    } else throw new Error('Invalid storage kind');
    const hasBody = method === 'PUT';
    if (hasBody) headers['Content-Type'] = String(req.headers['content-type'] || 'application/octet-stream');
    const response = await fetch(target, {
      method, headers, redirect: 'manual', signal: controller.signal, dispatcher: relayDispatcher(target),
      ...(hasBody ? { body: req.pipe(limitStream(maxBytes)), duplex: 'half' } : {}),
    });
    if (response.status >= 300 && response.status < 400) throw new Error('Storage redirects require configuring the final URL');
    const responseHeaders = { ...relayResponseHeaders, 'Content-Type': response.headers.get('content-type') || 'application/octet-stream' };
    if (response.headers.get('etag')) responseHeaders.ETag = response.headers.get('etag');
    res.writeHead(response.status, responseHeaders);
    if (response.body) await pipeline(Readable.fromWeb(response.body), limitStream(maxBytes), res);
    else res.end();
  } catch (error) {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    } else res.destroy();
  } finally {
    clearTimeout(timeout);
    req.off('aborted', abort);
    res.off('close', abort);
  }
}

module.exports = { proxyStorage };

/** 中转脚本声明的模型 HTTP 请求，输入地址与请求字节，返回流式响应并在断开时取消。 */
async function proxyScriptRequest(req, res) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(1000, Number(process.env.SCRIPT_REQUEST_TIMEOUT_MS) || 1800000));
  const maxBytes = Math.max(1, Number(process.env.SCRIPT_REQUEST_MAX_BYTES) || 134217728);
  /** 取消已断开的脚本请求，无输入，返回终止状态。 */
  const abort = () => { if (!res.writableFinished) controller.abort(); };
  res.on('close', abort);
  req.on('aborted', abort);
  try {
    const params = new URL(req.url, 'http://localhost').searchParams;
    const rawUrl = params.get('url');
    if (!rawUrl) {
      res.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: 'Missing model URL' }));
      return;
    }
    const target = new URL(rawUrl);
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) throw new Error('Invalid model URL');
    // Axios 在代理地址末尾追加的查询参数仍属于上游请求，按原顺序保留同名值。
    for (const [name, value] of params) {
      if (name !== 'url') target.searchParams.append(name, value);
    }
    const blocked = new Set(['host', 'connection', 'content-length', 'cookie', 'origin', 'referer', 'accept-encoding', 'transfer-encoding', 'upgrade', 'proxy-authorization', 'te', 'trailer', 'keep-alive', 'forwarded']);
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([name]) => !blocked.has(name) && !name.startsWith('sec-') && !name.startsWith('x-forwarded-')));
    if (!/^Bearer\s/i.test(headers.authorization || '')) delete headers.authorization;
    if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) throw new Error('Invalid model method');
    const hasBody = !['GET', 'HEAD'].includes(req.method);
    const response = await fetch(target, {
      method: req.method, headers, redirect: 'manual', signal: controller.signal, dispatcher: relayDispatcher(target),
      ...(hasBody ? { body: req.pipe(limitStream(maxBytes)), duplex: 'half' } : {}),
    });
    if (response.status >= 300 && response.status < 400) throw new Error('Configure the final model endpoint URL');
    res.writeHead(response.status, { ...relayResponseHeaders, 'Content-Type': response.headers.get('content-type') || 'application/octet-stream' });
    if (response.body) await pipeline(Readable.fromWeb(response.body), limitStream(maxBytes), res);
    else res.end();
  } catch (error) {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    } else res.destroy();
  } finally {
    clearTimeout(timeout);
    res.off('close', abort);
    req.off('aborted', abort);
  }
}

module.exports.proxyScriptRequest = proxyScriptRequest;
