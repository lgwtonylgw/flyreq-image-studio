/* 为已安装插件提供同源模块地址。输入浏览器资源请求，返回已缓存资源或 404。 */
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith('/_flyreq_plugin/')) return;
  const destinations = ['script', 'style', 'image', 'font', 'audio', 'video', ''];
  event.respondWith((async () => {
    if (event.request.method !== 'GET' || !destinations.includes(event.request.destination)) return new Response(null, { status: 404 });
    const cache = await caches.open('flyreq-plugin-files-v1');
    return await cache.match(event.request) || new Response(null, { status: 404 });
  })());
});
