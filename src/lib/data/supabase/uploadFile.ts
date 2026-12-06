import type { AppSupabase } from '../../supabase';

export type LocalFile = { uri: string; name: string; mimeType?: string; base64?: string };

const MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
  webp: 'image/webp', heic: 'image/heic', pdf: 'application/pdf',
};

export function resolveMime(f: LocalFile): string {
  if (f.mimeType && f.mimeType.includes('/') && f.mimeType !== 'application/octet-stream') return f.mimeType;
  const ext = f.name.split('.').pop()?.toLowerCase() ?? '';
  return MIME_BY_EXT[ext] ?? 'image/jpeg';
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function b64ToBuffer(input: string): ArrayBuffer {
  const s = input.replace(/^data:[^,]+,/, '').replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((s.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < s.length; i += 4) {
    const a = B64.indexOf(s[i]), b = B64.indexOf(s[i + 1]);
    const c = i + 2 < s.length ? B64.indexOf(s[i + 2]) : -1;
    const d = i + 3 < s.length ? B64.indexOf(s[i + 3]) : -1;
    out[o++] = (a << 2) | (b >> 4);
    if (c >= 0) out[o++] = ((b & 15) << 4) | (c >> 2);
    if (d >= 0) out[o++] = ((c & 3) << 6) | d;
  }
  return out.buffer.slice(0, o);
}

function preview(b: ArrayBuffer) {
  return Array.from(new Uint8Array(b.slice(0, 16))).map(x => x.toString(16).padStart(2, '0')).join(' ');
}

function looksLikeRealFile(b: ArrayBuffer) {
  const u = new Uint8Array(b.slice(0, 12));
  if (u.length < 8) return false;
  const jpeg = u[0] === 0xff && u[1] === 0xd8;
  const png  = u[0] === 0x89 && u[1] === 0x50 && u[2] === 0x4e && u[3] === 0x47;
  const pdf  = u[0] === 0x25 && u[1] === 0x50 && u[2] === 0x44 && u[3] === 0x46;
  const riff = u[0] === 0x52 && u[1] === 0x49 && u[2] === 0x46 && u[3] === 0x46;
  const heic = u[4] === 0x66 && u[5] === 0x74 && u[6] === 0x79 && u[7] === 0x70;
  return jpeg || png || pdf || riff || heic;
}

function readViaXhr(uri: string): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.onload = () => resolve(xhr.response as ArrayBuffer);
    xhr.onerror = () => reject(new Error('xhr failed'));
    xhr.responseType = 'arraybuffer';
    xhr.open('GET', uri, true);
    xhr.send(null);
  });
}

async function readBytes(file: LocalFile): Promise<ArrayBuffer> {
  const strategies: Array<[string, () => Promise<ArrayBuffer>]> = [
    ['picker-base64', async () => {
      if (!file.base64) throw new Error('no base64 on file');
      return b64ToBuffer(file.base64);
    }],
    ['expo-file-system legacy', async () => {
      const FS = require('expo-file-system/legacy');
      const b64 = await FS.readAsStringAsync(file.uri, { encoding: 'base64' });
      return b64ToBuffer(b64);
    }],
    ['xhr', () => readViaXhr(file.uri)],
    ['fetch', async () => (await fetch(file.uri)).arrayBuffer()],
  ];
  for (const [name, run] of strategies) {
    try {
      const b = await run();
      console.log('[read]', name, 'bytes=', b.byteLength, 'head=', preview(b));
      if (looksLikeRealFile(b)) return b;
    } catch (e) {
      console.log('[read] failed:', name, String(e));
    }
  }
  throw new Error('unreadable');
}

// Returns { error: null } on success, or { error: { message } }.
export async function uploadLocalFile(
  sb: AppSupabase, bucket: string, path: string, file: LocalFile, upsert = false
): Promise<{ error: { message: string } | null }> {
  const mime = resolveMime(file);
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return { error: { message: 'not_authenticated' } };

  let bytes: ArrayBuffer;
  try {
    bytes = await readBytes(file);
  } catch {
    console.log('[uploadLocalFile] could not read', file.uri);
    return { error: { message: 'The selected file could not be read. Please pick it again.' } };
  }

  const url =
    `${process.env.EXPO_PUBLIC_SUPABASE_URL}/storage/v1/object/${bucket}/` +
    path.split('/').map(encodeURIComponent).join('/');

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${session.access_token}`,
      apikey: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY!,
      'Content-Type': mime,
      'x-upsert': String(upsert),
      'cache-control': 'max-age=3600',
    },
    body: bytes,
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    console.log('[upload failed]', res.status, 'reply=', text);
    return { error: { message: text || `Upload failed (HTTP ${res.status})` } };
  }
  return { error: null };
}