// よみあげ帳 用の本文取得サーバー（Cloudflare Workers に貼り付けて使う）
// note.com の記事だけを取りに行き、アプリから読めるように返します。
export default {
  async fetch(request) {
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });

    const target = new URL(request.url).searchParams.get('url');
    let url;
    try { url = new URL(target); } catch { return new Response('url がありません', { status: 400, headers: cors }); }
    if (url.protocol !== 'https:' || !(url.hostname === 'note.com' || url.hostname.endsWith('.note.com'))) {
      return new Response('note.com 以外には使えません', { status: 403, headers: cors });
    }

    const res = await fetch(url.toString(), {
      headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130 Mobile Safari/537.36' },
    });
    return new Response(res.body, {
      status: res.status,
      headers: { ...cors, 'Content-Type': res.headers.get('Content-Type') || 'text/plain' },
    });
  },
};
