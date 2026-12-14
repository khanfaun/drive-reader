// Trang đọc: điều khiển chung cho PDF, truyện nén và sách chữ
import { kindOf, openComic, openBook } from './formats.js';

const CDN = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38';
const pdfjs = await import(`${CDN}/build/pdf.min.mjs`);
globalThis.pdfjsLib = pdfjs; // pdf_viewer.mjs đọc biến toàn cục này
const { EventBus, PDFViewer, PDFLinkService } = await import(`${CDN}/web/pdf_viewer.mjs`);
pdfjs.GlobalWorkerOptions.workerSrc = `${CDN}/build/pdf.worker.min.mjs`;

const $ = (id) => document.getElementById(id);
const container = $('container');
const mobile = matchMedia('(pointer: coarse)').matches;
const eventBus = new EventBus();
const linkService = new PDFLinkService({ eventBus });
const viewer = new PDFViewer({
  container,
  eventBus,
  linkService,
  removePageBorders: true,
  // Điện thoại ít RAM: giới hạn kích thước canvas
  maxCanvasPixels: mobile ? 5_242_880 : 16_777_216,
});
linkService.setViewer(viewer);

let engine = null; // { turn, goto, zoom, fit, layout, destroy, theme? }
let session = 0;
let task = null;
let abort = null;
let pdfStart = null;
let onEdge = () => {};

const setStatus = (text) => { $('status').textContent = text; };
const toggleBars = (hide) => $('reader').classList.toggle('immersive', hide);
const isDarkTheme = () => document.documentElement.dataset.theme === 'dark';

// ---- PDF ----
function applyPdfLayout() {
  viewer.currentScaleValue = 'page-width';
}
const pdfEngine = {
  goto: (n) => { if (n >= 1 && n <= viewer.pagesCount) viewer.currentPageNumber = n; },
  turn: (step) => {
    const next = viewer.currentPageNumber + step;
    if (next < 1 || next > viewer.pagesCount) return false;
    viewer.currentPageNumber = next;
    return true;
  },
  // trên điện thoại, thu nhỏ hết cỡ là vừa đúng chiều ngang màn hình
  zoom(factor) {
    const before = viewer.currentScale;
    const width = viewer.getPageView(viewer.currentPageNumber - 1).viewport.width;
    const fit = before * container.clientWidth / width;
    const next = before * factor;
    if (mobile && next <= fit) viewer.currentScaleValue = 'page-width';
    else viewer.currentScale = Math.min(mobile ? fit * 5 : 5, Math.max(0.3, next));
    return viewer.currentScale / before;
  },
  destroy() {
    viewer.setDocument(null);
    linkService.setDocument(null);
  },
};
eventBus.on('pagesinit', () => {
  if (!pdfStart) return;
  const { page, report } = pdfStart;
  applyPdfLayout();
  const start = Math.min(Math.max(1, page), viewer.pagesCount);
  viewer.currentPageNumber = start;
  engine = pdfEngine; // chỉ lưu tiến trình sau khi đã khôi phục đúng trang
  setStatus('');
  report(start, viewer.pagesCount);
});
eventBus.on('pagechanging', ({ pageNumber }) => {
  if (engine === pdfEngine) pdfStart.report(pageNumber, viewer.pagesCount);
});

async function openPdf(source, page, report, id) {
  pdfStart = { page, report };
  const current = (task = pdfjs.getDocument({
    ...(source.data ? { data: await source.data.arrayBuffer() } : { url: source.url, httpHeaders: source.headers }),
    cMapUrl: `${CDN}/cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${CDN}/standard_fonts/`,
  }));
  current.onProgress = ({ loaded, total }) => {
    if (id === session && !engine) setStatus(total ? `Đang tải ${Math.min(100, Math.round(loaded / total * 100))}%` : 'Đang tải...');
  };
  current.onPassword = (update, reason) => {
    const password = prompt(reason === 2 ? 'Sai mật khẩu, nhập lại:' : 'PDF có mật khẩu:');
    if (password === null) current.destroy();
    else update(password);
  };
  const doc = await current.promise;
  if (id !== session) return;
  viewer.setDocument(doc);
  linkService.setDocument(doc);
}

// ---- Định dạng khác phải tải trọn file ----
async function download(source, id) {
  if (source.data) return new File([source.data], source.name);
  abort = new AbortController();
  const response = await fetch(source.url, { headers: source.headers, signal: abort.signal });
  if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
  const total = Number(response.headers.get('Content-Length'));
  const chunks = [];
  let loaded = 0;
  for (const stream = response.body.getReader(); ;) {
    const { done, value } = await stream.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    if (id === session) setStatus(total ? `Đang tải ${Math.round(loaded / total * 100)}%` : `Đang tải ${(loaded / 1048576).toFixed(1)} MB`);
  }
  return new File(chunks, source.name);
}

export function close() {
  session++;
  abort?.abort();
  task?.destroy();
  task = abort = null;
  const old = engine;
  engine = null;
  pdfStart = null;
  old?.destroy();
  pdfEngine.destroy();
  $('comic').replaceChildren();
  $('book').replaceChildren();
  $('page').value = 1;
  $('total').textContent = 0;
  for (const node of [container, $('comic')]) node.classList.remove('zoomed');
  setStatus('');
  toggleBars(false);
}

// source: { name, url, headers } hoặc { name, data }
export async function open(source, { page = 1, location, progress, edge } = {}) {
  close();
  const id = session;
  const kind = kindOf(source.name);
  onEdge = edge ?? (() => {});
  container.hidden = kind !== 'pdf';
  $('comic').hidden = kind !== 'comic';
  $('book').hidden = kind !== 'book';
  $('reader').dataset.kind = kind;

  const report = (current, total, extra) => {
    if (id !== session) return;
    $('page').value = current;
    $('page').max = total;
    $('total').textContent = kind === 'book' ? '100%' : total;
    progress?.(current, total, extra);
  };

  setStatus('Đang tải...');
  try {
    if (kind === 'pdf') return await openPdf(source, page, report, id);
    const file = await download(source, id);
    if (id !== session) return;
    setStatus('Đang mở...');
    // báo tiến trình sau khi engine đã sẵn sàng, tránh ghi đè trang đã lưu
    let pending = null;
    let readyEngine = false;
    const gated = (...args) => { if (readyEngine) report(...args); else pending = args; };
    const created = kind === 'comic'
      ? await openComic(file, $('comic'), { page, report: gated })
      : await openBook(file, $('book'), { page, location, report: gated, attach, dark: isDarkTheme });
    if (id !== session) return created.destroy();
    engine = created;
    readyEngine = true;
    if (pending) report(...pending);
    setStatus('');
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
  target.addEventListener('click', (e) => {
    if (e.target.closest?.('a[href]') || String((target.defaultView ?? window).getSelection())) return;
    const box = stage.getBoundingClientRect();
    const x = (screenX(e.clientX) - box.left) / box.width;
    const book = target.nodeType === Node.DOCUMENT_NODE;
    if (book && (x < 0.3 || x > 0.7)) turn(x > 0.7 ? 1 : -1);
    else toggleBars(!$('reader').classList.contains('immersive'));
  });
  // sách chữ: chụm để đổi cỡ chữ. PDF và truyện ảnh: phóng quanh điểm giữa hai ngón
  const book = target.nodeType === Node.DOCUMENT_NODE;
  const zoomed = () => (target === container ? $('viewer') : target);
  const reset = () => {
    if (!book) zoomed().style.transform = zoomed().style.transformOrigin = '';
    pinch = null;
  };
  target.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 2) return;
    const [a, b] = e.touches;
    const box = stage.getBoundingClientRect();
    pinch = {
      start: distance(e.touches),
      ratio: 1,
      x: (a.clientX + b.clientX) / 2 - box.left,
      y: (a.clientY + b.clientY) / 2 - box.top,
    };
    if (target === container) zoomed().style.transformOrigin = `${target.scrollLeft + pinch.x}px ${target.scrollTop + pinch.y}px`;
    else if (!book) zoomed().style.transformOrigin = `${pinch.x}px ${pinch.y}px`;
  }, { passive: true });
  target.addEventListener('touchmove', (e) => {
    if (!pinch || e.touches.length !== 2) return;
    e.preventDefault();
    pinch.ratio = distance(e.touches) / pinch.start;
    // xem trước ngay dưới ngón tay, render lại khi thả
    if (!book) zoomed().style.transform = `scale(${pinch.ratio})`;
  }, { passive: false });
  target.addEventListener('touchend', (e) => {
    if (!pinch || e.touches.length) return;
    const { ratio, x, y } = pinch;
    reset();
    if (!engine) return;
    const left = target.scrollLeft;
    const top = target.scrollTop;
    const applied = engine.zoom(ratio);
    if (book) return;
    // chỉ cho kéo ngang khi trang thực sự rộng hơn màn hình
    target.classList.toggle('zoomed', target.scrollWidth > target.clientWidth * 1.02);
    target.scrollLeft = (left + x) * applied - x;
    target.scrollTop = (top + y) * applied - y;
  });
  target.addEventListener('touchcancel', reset);

  // Đang phóng to: vuốt chủ yếu theo chiều dọc thì giữ nguyên vị trí ngang
  if (book) return;
  let drag = null;
  target.addEventListener('touchstart', (e) => {
    drag = e.touches.length === 1 && target.classList.contains('zoomed')
      ? { x: e.touches[0].clientX, y: e.touches[0].clientY, left: target.scrollLeft, vertical: null }
      : null;
  }, { passive: true });
  target.addEventListener('touchmove', (e) => {
    if (!drag || drag.vertical !== null || e.touches.length !== 1) return;
    const dx = Math.abs(e.touches[0].clientX - drag.x);
    const dy = Math.abs(e.touches[0].clientY - drag.y);
    // phải vuốt ngang rõ ràng mới tính là kéo ngang
    if (dx + dy > 6) drag.vertical = dx < dy * 1.5;
  }, { passive: true });
  target.addEventListener('scroll', () => {
    if (drag?.vertical && target.scrollLeft !== drag.left) target.scrollLeft = drag.left;
  }, { passive: true });
}
attach(container);
attach($('comic'));

addEventListener('resize', () => {
  // Chỉ canh lại khi người dùng đang ở chế độ vừa khung
  if (engine === pdfEngine && viewer.currentScaleValue === 'page-width') applyPdfLayout();
});

$('page').addEventListener('change', () => engine?.goto(Number($('page').value)));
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
