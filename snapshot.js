// Ảnh các trang quanh chỗ đang đọc, lưu trên máy để mở lại là thấy ngay
import { load, save } from './drive.js';

export const AROUND = 5; // số trang lưu trước và sau trang đang đọc
const CHAPTERS = 5; // chỉ giữ vài chương gần nhất cho đỡ tốn bộ nhớ
const key = (id, name) => `/_snap/${id}/${name}`;
const store = () => caches.open('snapshots');

// Thứ tự ưu tiên: trang đang đọc, các trang phía dưới, rồi ngược lên phía trên
export function around(page, total) {
  const down = Array.from({ length: AROUND + 1 }, (_, i) => page + i);
  const up = Array.from({ length: AROUND }, (_, i) => page - 1 - i);
  return [...down, ...up].filter((n) => n >= 1 && n <= total);
}

async function remove(cache, id, keep = () => false) {
  for (const request of await cache.keys()) {
    const [, , owner, name] = new URL(request.url).pathname.split('/');
    if (owner === id && !keep(name)) await cache.delete(request);
  }
}

// Trình lưu cho một chương. Lỗi bộ nhớ thì bỏ qua, app vẫn đọc bình thường
export async function writer(id) {
  if (!id || !globalThis.caches) return null;
  try {
    const cache = await store();
    const recent = [id, ...load('snapshots', []).filter((item) => item !== id)];
    for (const old of recent.slice(CHAPTERS)) await remove(cache, old);
    save('snapshots', recent.slice(0, CHAPTERS));
    const have = new Set();
    for (const request of await cache.keys()) {
      const [, , owner, name] = new URL(request.url).pathname.split('/');
      if (owner === id && name !== 'info') have.add(Number(name));
    }
    return {
      have,
      async put(page, blob) {
        await cache.put(key(id, page), new Response(blob));
        have.add(page);
      },
      info: (data) => cache.put(key(id, 'info'), Response.json(data)),
      // bỏ các trang đã đi xa
      async prune(page) {
        await remove(cache, id, (name) => name === 'info' || Math.abs(Number(name) - page) <= AROUND);
        for (const n of have) if (Math.abs(n - page) > AROUND) have.delete(n);
      },
    };
  } catch {
    return null;
  }
}

// { total, ratios, urls: Map<trang, blob URL> } hoặc null
export async function read(id, page) {
  if (!id || !globalThis.caches) return null;
  try {
    const cache = await store();
    const info = await (await cache.match(key(id, 'info')))?.json();
    if (!info) return null;
    const urls = new Map();
    for (const n of around(page, info.total)) {
      const hit = await cache.match(key(id, n));
      if (hit) urls.set(n, URL.createObjectURL(await hit.blob()));
    }
    return urls.has(page) ? { ...info, urls } : null;
  } catch {
    return null;
  }
}
