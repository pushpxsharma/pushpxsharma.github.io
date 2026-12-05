// LegalDesk data sync, Cloudflare Pages Function.
// Route: /api/data   KV binding required: LEGALDESK_KV
//
// Stores the whole practice-data document (one JSON blob, files excluded)
// in KV under a single key, with a version counter used as an ETag so the
// client can poll cheaply (304 when unchanged) and push safely (409 on a
// concurrent write, which the client re-merges). This runs behind
// Cloudflare Access, so only the authenticated owner can reach it.

const KEY = 'doc';

function json(body, status, ver) {
  const h = {
    'content-type': 'application/json;charset=utf-8',
    'cache-control': 'no-store'
  };
  if (ver != null) h['ETag'] = '"' + ver + '"';
  const out = body == null ? '' : (typeof body === 'string' ? body : JSON.stringify(body));
  return new Response(out, { status: status || 200, headers: h });
}

async function readRec(kv) {
  const raw = await kv.get(KEY);
  if (!raw) return { v: 0, d: '{}' };
  try {
    const rec = JSON.parse(raw);
    return { v: rec.v || 0, d: rec.d || '{}' };
  } catch (e) {
    // Legacy or corrupt value: treat the raw text as the document.
    return { v: 0, d: raw };
  }
}

export async function onRequestGet(ctx) {
  const kv = ctx.env.LEGALDESK_KV;
  if (!kv) return json({ error: 'KV binding LEGALDESK_KV is missing' }, 500);
  const rec = await readRec(kv);
  const inm = (ctx.request.headers.get('If-None-Match') || '').replace(/"/g, '');
  if (inm && inm === String(rec.v)) {
    return new Response(null, { status: 304, headers: { 'ETag': '"' + rec.v + '"', 'cache-control': 'no-store' } });
  }
  return json(rec.d, 200, rec.v);
}

export async function onRequestPut(ctx) {
  const kv = ctx.env.LEGALDESK_KV;
  if (!kv) return json({ error: 'KV binding LEGALDESK_KV is missing' }, 500);
  let body;
  try { body = await ctx.request.text(); } catch (e) { return json({ error: 'bad body' }, 400); }
  if (!body) return json({ error: 'empty body' }, 400);
  if (body.length > 24 * 1024 * 1024) return json({ error: 'document too large' }, 413);
  try { JSON.parse(body); } catch (e) { return json({ error: 'invalid json' }, 400); }
  const rec = await readRec(kv);
  const ifm = (ctx.request.headers.get('If-Match') || '').replace(/"/g, '');
  if (ifm !== '' && ifm !== String(rec.v)) {
    return json({ error: 'conflict', current: rec.v }, 409, rec.v);
  }
  const next = (rec.v || 0) + 1;
  await kv.put(KEY, JSON.stringify({ v: next, d: body }));
  return json({ ok: true, ver: next }, 200, next);
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: { 'allow': 'GET,PUT,OPTIONS' } });
}
