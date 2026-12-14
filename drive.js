// Gọi Google Drive API + lưu dữ liệu trong trình duyệt
import { EXTENSIONS } from './formats.js';

const API = 'https://www.googleapis.com/drive/v3/files';
const FOLDER = 'application/vnd.google-apps.folder';
const SHORTCUT = 'application/vnd.google-apps.shortcut';

export const load = (name, fallback) => {
  try { return JSON.parse(localStorage.getItem(name)) ?? fallback; } catch { return fallback; }
};
export const save = (name, value) => {
  try { localStorage.setItem(name, JSON.stringify(value)); } catch { /* bộ nhớ đầy */ }
};

// id -> { name, parent, resourceKey }
export const meta = load('meta', {});
export const remember = (id, info) => {
  meta[id] = { ...meta[id], ...info };
  save('meta', meta);
};

export const apiKey = () => localStorage.getItem('driveApiKey');

export function parseDriveLink(text) {
  const id = text.match(/(?:\/d\/|\/folders\/|[?&]id=)([\w-]{10,})/)?.[1] ?? text.match(/^[\w-]{20,}$/)?.[0];
  const resourceKey = text.match(/[?&]resourcekey=([\w-]+)/)?.[1];
  return id ? { id, resourceKey } : null;
}

export const resourceHeaders = (...ids) => {
  const keys = ids.filter((id) => meta[id]?.resourceKey).map((id) => `${id}/${meta[id].resourceKey}`);
  return keys.length ? { 'X-Goog-Drive-Resource-Keys': keys.join(',') } : {};
};

export const mediaUrl = (id) => `${API}/${id}?alt=media&supportsAllDrives=true&key=${encodeURIComponent(apiKey())}`;

async function request(path, params, ids) {
  const query = new URLSearchParams({ ...params, supportsAllDrives: 'true', key: apiKey() });
  const response = await fetch(`${API}${path}?${query}`, { headers: resourceHeaders(...ids) });
  if (!response.ok) throw Object.assign(new Error(`Drive API ${response.status}`), { status: response.status });
  return response.json();
}

export const getInfo = (id) => request(`/${id}`, { fields: 'id,name,mimeType' }, [id]);

// Dung lượng hiện tại (byte); hỏi lại Drive phòng khi file đã được thay
export async function sizeOf(id) {
  try {
    const { size } = await request(`/${id}`, { fields: 'size' }, [id]);
    return Number(size) || 0;
  } catch {
    return meta[id]?.size ?? 0;
  }
}

const collator = new Intl.Collator('vi', { numeric: true, sensitivity: 'base' });
const cache = new Map();

// { folders, pdfs, images } của một thư mục, sắp theo số tự nhiên (Chap 2 < Chap 10)
export function list(folderId) {
  if (!cache.has(folderId)) {
    const promise = fetchList(folderId);
    cache.set(folderId, promise);
    promise.catch(() => cache.delete(folderId));
  }
  return cache.get(folderId);
}
export const clearCache = () => cache.clear();
// Lấy lại danh sách mới nhất của một thư mục
export function refresh(folderId) {
  cache.delete(folderId);
  return list(folderId);
}

async function fetchList(folderId) {
  const files = [];
  let pageToken = '';
  do {
    const data = await request('', {
      q: `'${folderId}' in parents and trashed=false`,
      fields: 'nextPageToken,files(id,name,mimeType,resourceKey,thumbnailLink,shortcutDetails,size)',
      pageSize: '1000',
      includeItemsFromAllDrives: 'true',
      ...(pageToken && { pageToken }),
    }, [folderId]);
    files.push(...data.files);
    pageToken = data.nextPageToken;
  } while (pageToken);

  const result = { folders: [], pdfs: [], images: [] };
  for (const file of files) {
    const target = file.mimeType === SHORTCUT ? file.shortcutDetails : null;
    const item = {
      id: target?.targetId ?? file.id,
      name: file.name,
      mimeType: target?.targetMimeType ?? file.mimeType,
      resourceKey: target?.targetResourceKey ?? file.resourceKey,
      thumbnail: file.thumbnailLink,
    };
    const group = item.mimeType === FOLDER ? result.folders
      : item.mimeType === 'application/pdf' || EXTENSIONS.test(item.name) ? result.pdfs
      : item.mimeType?.startsWith('image/') ? result.images : null;
    if (!group) continue;
    group.push(item);
    meta[item.id] = { ...meta[item.id], name: item.name, parent: folderId, resourceKey: item.resourceKey, size: target ? 0 : Number(file.size) || 0 };
  }
  Object.values(result).forEach((group) => group.sort((a, b) => collator.compare(a.name, b.name)));
  save('meta', meta);
  return result;
}

// Ảnh bìa: ảnh trong thư mục, hoặc thumbnail chương đầu, hoặc tìm sâu thêm 1 cấp
export async function cover(folderId, depth = 1) {
  const { folders, pdfs, images } = await list(folderId);
  const found = images.find((f) => /cover|bia|bìa/i.test(f.name)) ?? images[0] ?? pdfs[0];
  if (found?.thumbnail) return found.thumbnail.replace(/=s\d+$/, '=s400');
  return depth > 0 && folders[0] ? cover(folders[0].id, depth - 1) : null;
}
