// Trang đọc: điều khiển chung cho PDF, truyện nén và sách chữ
import { kindOf, openComic, openBook, openPdf, openSnapshot } from './formats.js';
import { read } from './snapshot.js';

const CDN = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38';
const pdfjs = await import(`${CDN}/build/pdf.min.mjs`);
pdfjs.GlobalWorkerOptions.workerSrc = `${CDN}/build/pdf.worker.min.mjs`;

const $ = (id) => document.getElementById(id);
let engine = null; // { turn, goto, zoom, fit, layout, destroy, theme? }
let session = 0;
let task = null;
let abort = null;
let onEdge = () => {};

const setStatus = (text) => { $('status').textContent = text; };

// Hiện số MB đã tải; lâu không nhúc nhích thì báo để biết là đang đứng chứ không phải chậm
let stall = 0;
const progressText = (loaded, total) => {
  const mb = (bytes) => (bytes / 1048576).toFixed(1);
  if (!total) return `Đang tải ${mb(loaded)} MB`;
  return `Đang tải ${Math.min(100, Math.round(loaded / total * 100))}% (${mb(loaded)}/${mb(total)} MB)`;
};
function showProgress(loaded, total) {
  clearTimeout(stall);
  const text = progressText(loaded, total);
  setStatus(text);
  stall = setTimeout(() => {
    if ($('status').textContent === text) setStatus(`${text} · không nhận thêm dữ liệu, kiểm tra mạng hoặc mở lại chương`);
  }, 30_000);
}
const toggleBars = (hide) => $('reader').classList.toggle('immersive', hide);
const isDarkTheme = () => document.documentElement.dataset.theme === 'dark';

// ---- PDF ----
const BIG = 100 * 1048576; // file lớn hơn mức này thì không giữ cả file trong bộ nhớ

// Chỉ xin Drive đúng đoạn đang cần, đứt thì thử lại
function rangeSource(source, length, id) {
  const transport = new pdfjs.PDFDataRangeTransport(length, null);
  const controller = new AbortController();
  transport.abort = () => controller.abort();
  transport.requestDataRange = async (begin, end) => {
    for (let attempt = 1; !controller.signal.aborted; attempt++) {
      try {
        const response = await fetch(source.url, {
          headers: { ...source.headers, Range: `bytes=${begin}-${end - 1}` },
          signal: controller.signal,
        });
        if (response.status !== 206) {
          controller.abort(); // máy chủ gửi cả file: dừng ngay
          throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
        }
        transport.onDataRange(begin, new Uint8Array(await response.arrayBuffer()));
        return;
      } catch (error) {
        if (attempt < 4 && !controller.signal.aborted) {
          await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
          continue;
        }
        if (id === session) setStatus(`Không tải được trang: ${error.message}. Mở lại chương để thử lại.`);
        return;
      }
    }
  };
  return { range: transport, disableAutoFetch: true, disableStream: true, rangeChunkSize: 1048576 };
}

async function loadPdf(source, id) {
  const size = source.data ? 0 : await source.size?.();
  const input = source.data ? { data: await source.data.arrayBuffer() }
    : size > BIG ? rangeSource(source, size, id)
    : { url: source.url, httpHeaders: source.headers };
  if (id !== session) throw new Error('cancelled');
  const current = (task = pdfjs.getDocument({
    ...input,
    cMapUrl: `${CDN}/cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${CDN}/standard_fonts/`,
  }));
  current.onProgress = ({ loaded, total }) => {
    if (id !== session || engine) return;
    // tải đủ rồi nhưng máy còn đang đọc cấu trúc file
    if (total && loaded >= total) setStatus('Đang mở file...');
    else showProgress(loaded, total);
  };
  current.onPassword = (update, reason) => {
    const password = prompt(reason === 2 ? 'Sai mật khẩu, nhập lại:' : 'PDF có mật khẩu:');
    if (password === null) current.destroy();
    else update(password);
  };
  return current.promise;
}

// ---- Định dạng khác phải tải trọn file ----
async function fetchFile(source, signal, onProgress) {
  const response = await fetch(source.url, { headers: source.headers, signal });
  if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
  const total = Number(response.headers.get('Content-Length'));
  const chunks = [];
  let loaded = 0;
  for (const stream = response.body.getReader(); ;) {
    const { done, value } = await stream.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onProgress?.(loaded, total);
  }
  return new File(chunks, source.name);
}
function download(source, id) {
  if (source.data) return new File([source.data], source.name);
  abort = new AbortController();
  return fetchFile(source, abort.signal, (loaded, total) => { if (id === session && !engine) showProgress(loaded, total); });
}

// Giữ sẵn đúng một chương kế tiếp trong bộ nhớ
let ahead = null; // { url, controller, file }
export async function preload(source) {
  if (ahead?.url === source.url) return;
  const before = session;
  const size = await source.size?.();
  if (before !== session || ahead?.url === source.url) return;
  ahead?.controller.abort();
  ahead = null;
  if (size > BIG) return; // chương sau quá lớn thì không tải sẵn
  const controller = new AbortController();
  const entry = { url: source.url, controller, loaded: 0, total: 0, watch: null };
  entry.file = fetchFile(source, controller.signal, (loaded, total) => {
    Object.assign(entry, { loaded, total });
    entry.watch?.(loaded, total);
  }).catch(() => null);
  ahead = entry;
}

export function close() {
  session++;
  clearTimeout(stall);
  abort?.abort();
  task?.destroy();
  task = abort = null;
  const old = engine;
  engine = null;
  old?.destroy();
  $('comic').replaceChildren();
  $('book').replaceChildren();
  setStatus('');
  toggleBars(false);
}

// source: { name, url, headers } hoặc { name, data }
export async function open(source, { id: fileId, page = 1, offset = 0, location, progress, edge } = {}) {
  close();
  const id = session;
  const kind = kindOf(source.name);
  onEdge = edge ?? (() => {});
  $('comic').hidden = kind === 'book';
  $('book').hidden = kind !== 'book';
  $('reader').dataset.kind = kind;

  const report = (current, total, extra) => {
    if (id !== session) return;
    progress?.(current, total, extra);
  };

  setStatus('Đang tải...');
  // mở chương khác thì bỏ bản tải sẵn, trả lại bộ nhớ
  if (ahead && ahead.url !== source.url) {
    ahead.controller.abort();
    ahead = null;
  }
  try {
    if (source.url && ahead?.url === source.url) {
      if (ahead.loaded) showProgress(ahead.loaded, ahead.total);
      ahead.watch = (loaded, total) => { if (id === session) showProgress(loaded, total); };
      const file = await ahead.file; // tải trước hỏng thì tải lại như thường
      if (id !== session) return;
      if (file) source = { name: source.name, data: file };
    }
    const snapshot = kind === 'book' ? null : await read(fileId, page);
    if (id !== session) return;
    // vị trí mới nhất, để chuyển từ ảnh xem tạm sang bản đầy đủ không bị lùi lại
    let at = { page, offset };
    // báo tiến trình sau khi engine đã sẵn sàng, tránh ghi đè trang đã lưu
    let pending = null;
    let readyEngine = false;
    const gated = (current, total, extra) => {
      at = { page: current, offset: extra?.offset ?? 0 };
      if (readyEngine) report(current, total, extra);
      else pending = [current, total, extra];
    };
    const use = (created) => {
      engine = created;
      readyEngine = true;
      if (pending) report(...pending);
      pending = null;
      setStatus('');
    };

    if (kind === 'pdf') {
      const loading = loadPdf(source, id);
      const created = await openPdf(loading, $('comic'), { page, offset, report: gated, id: fileId, snapshot });
      if (id !== session) return created.destroy();
      use(created);
      await loading;
      return;
    }
    if (snapshot && kind === 'comic') use(openSnapshot($('comic'), snapshot, { ...at, report: gated }));
    const file = await download(source, id);
    if (id !== session) return;
    if (!engine) setStatus('Đang mở...');
    const options = { ...at, report: gated, id: fileId };
    engine?.destroy();
    engine = null;
    readyEngine = false;
    const created = kind === 'comic'
      ? await openComic(file, $('comic'), options)
      : await openBook(file, $('book'), { page, location, report: gated, attach, dark: isDarkTheme });
    if (id !== session) return created.destroy();
    use(created);
  } catch (error) {
    if (id !== session) return;
    const hint = {
      403: 'Bị từ chối: kiểm tra API key, quyền chia sẻ, hoặc Drive đang giới hạn lượt tải.',
      404: 'Không thấy file: cần chia sẻ "Bất kỳ ai có đường liên kết".',
    }[error.status];
    setStatus(hint ?? `Không mở được: ${error.message}`);
  }
}

// ---- Điều khiển chung ----
// Lật trang; hết chương thì sang chương trước/sau
function turn(step) {
  if (engine && !engine.turn(step)) onEdge(step);
}

function onKey(e) {
  if ($('reader').hidden || e.target.closest?.('input, select, dialog') || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  e.preventDefault();
  turn(e.key === 'ArrowRight' ? 1 : -1);
}
document.addEventListener('keydown', onKey);

// Chạm: ẩn/hiện thanh công cụ (sách chữ: chạm hai bên để lật). Chụm hai ngón để zoom.
// `target` là khung đọc hoặc tài liệu trong iframe của sách.
function attach(target) {
  const stage = $('stage');
  let pinch = null;
  const distance = ([a, b]) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  // toạ độ trong iframe lệch so với màn hình, quy về toạ độ màn hình
  const screenX = (clientX) => clientX + (target.defaultView?.frameElement?.getBoundingClientRect().left ?? 0);

  if (target.nodeType === Node.DOCUMENT_NODE) target.addEventListener('keydown', onKey);
  let tap = null; // lần chạm đầu đang chờ xem có chạm đúp không
  target.addEventListener('click', (e) => {
    if (e.target.closest?.('a[href]') || String((target.defaultView ?? window).getSelection())) return;
    const box = stage.getBoundingClientRect();
    const x = (screenX(e.clientX) - box.left) / box.width;
    const book = target.nodeType === Node.DOCUMENT_NODE;
    if (book && (x < 0.3 || x > 0.7)) turn(x > 0.7 ? 1 : -1);
    else if (book) toggleBars(!$('reader').classList.contains('immersive'));
    else if (tap && e.timeStamp - tap.time < 300 && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) < 40) {
      clearTimeout(tap.timer);
      tap = null;
      engine?.toggleZoom?.(e.clientX - box.left, e.clientY - box.top);
    } else {
      clearTimeout(tap?.timer);
      tap = {
        time: e.timeStamp,
        x: e.clientX,
        y: e.clientY,
        timer: setTimeout(() => {
          tap = null;
          if (engine) toggleBars(!$('reader').classList.contains('immersive'));
        }, 300),
      };
    }
  });
  // sách chữ: chụm để đổi cỡ chữ. PDF và truyện ảnh: phóng quanh điểm giữa hai ngón
  const book = target.nodeType === Node.DOCUMENT_NODE;
  const reset = () => {
    engine?.endPreview?.();
    pinch = null;
    target.removeEventListener('touchmove', move);
  };
  const move = (e) => {
    if (!pinch || e.touches.length !== 2) return;
    e.preventDefault();
    pinch.ratio = distance(e.touches) / pinch.start;
    // xem trước ngay dưới ngón tay, render lại khi thả
    engine?.preview?.(pinch.ratio, pinch.x, pinch.y);
  };
  target.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 2) return;
    target.addEventListener('touchmove', move, { passive: false });
    const [a, b] = e.touches;
    const box = stage.getBoundingClientRect();
    pinch = {
      start: distance(e.touches),
      ratio: 1,
      x: (a.clientX + b.clientX) / 2 - box.left,
      y: (a.clientY + b.clientY) / 2 - box.top,
    };
  }, { passive: true });
  target.addEventListener('touchend', (e) => {
    if (!pinch || e.touches.length) return;
    const { ratio, x, y } = pinch;
    reset();
    engine?.zoom(ratio, x, y);
  });
  target.addEventListener('touchcancel', reset);
}
attach($('comic'));
document.addEventListener('gesturestart', (e) => { if (!$('reader').hidden) e.preventDefault(); });

$('first').onclick = () => engine?.goto(0);
$('zoomIn').onclick = () => engine?.zoom(1.15);
$('zoomOut').onclick = () => engine?.zoom(1 / 1.15);
// ---- Giao diện sáng/tối ----
function applyTheme() {
  const theme = localStorage.getItem('theme') ?? 'dark';
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]').content = theme === 'dark' ? '#202124' : '#ffffff';
  for (const button of document.querySelectorAll('.theme')) button.textContent = theme === 'dark' ? '☀' : '☾';
  engine?.theme?.();
}
for (const button of document.querySelectorAll('.theme')) {
  button.onclick = () => {
    localStorage.setItem('theme', isDarkTheme() ? 'light' : 'dark');
    applyTheme();
  };
}
applyTheme();
