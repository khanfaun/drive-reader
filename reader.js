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
const stopGlide = [];
let onEdge = () => {};

const setStatus = (text) => { $('status').textContent = text; };
const toggleBars = (hide) => $('reader').classList.toggle('immersive', hide);
const isDarkTheme = () => document.documentElement.dataset.theme === 'dark';

// ---- PDF ----
let narrowest = 0; // bề ngang trang hẹp nhất ở tỉ lệ 1
let atFit = true;
function fitScale() {
  if (narrowest) return container.clientWidth / narrowest;
  const width = viewer.getPageView(viewer.currentPageNumber - 1).viewport.width;
  return viewer.currentScale * container.clientWidth / width;
}
function applyPdfLayout() {
  atFit = true;
  if (mobile && narrowest) viewer.currentScale = fitScale();
  else viewer.currentScaleValue = 'page-width';
}
const centerX = (target) => { target.scrollLeft = (target.scrollWidth - target.clientWidth) / 2; };
// Chỉ mở kéo ngang khi trang đang xem rộng hơn màn hình
function updatePan(target) {
  let widest = 0;
  const top = target.scrollTop;
  const bottom = top + target.clientHeight;
  for (const node of target === container ? $('viewer').children : target.children) {
    if (node.offsetTop + node.offsetHeight > top && node.offsetTop < bottom) widest = Math.max(widest, node.offsetWidth);
  }
  const wide = widest > target.clientWidth * 1.02;
  if (!wide) centerX(target);
  target.classList.toggle('zoomed', wide);
}
eventBus.on('pagesloaded', () => {
  if (!mobile || !pdfStart) return;
  const widths = Array.from({ length: viewer.pagesCount }, (_, i) => viewer.getPageView(i).viewport.width / viewer.currentScale);
  narrowest = Math.min(...widths);
  if (atFit) {
    const page = viewer.currentPageNumber;
    applyPdfLayout();
    viewer.currentPageNumber = page;
  }
  centerX(container);
  updatePan(container);
});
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
    const fit = fitScale();
    const next = before * factor;
    atFit = mobile && next <= fit;
    if (mobile) viewer.currentScale = atFit ? fit : Math.min(fit * 5, next);
    else viewer.currentScale = Math.min(5, Math.max(0.3, next));
    return viewer.currentScale / before;
  },
  destroy() {
    narrowest = 0;
    atFit = true;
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
    onProgress?.(total ? `Đang tải ${Math.round(loaded / total * 100)}%` : `Đang tải ${(loaded / 1048576).toFixed(1)} MB`);
  }
  return new File(chunks, source.name);
}
function download(source, id) {
  if (source.data) return new File([source.data], source.name);
  abort = new AbortController();
  return fetchFile(source, abort.signal, (text) => { if (id === session) setStatus(text); });
}

// Giữ sẵn đúng một chương kế tiếp trong bộ nhớ
let ahead = null; // { url, controller, file }
export function preload(source) {
  if (ahead?.url === source.url) return;
  ahead?.controller.abort();
  const controller = new AbortController();
  ahead = { url: source.url, controller, file: fetchFile(source, controller.signal).catch(() => null) };
}

export function close() {
  session++;
  abort?.abort();
  task?.destroy();
  task = abort = null;
  stopGlide.forEach((stop) => stop());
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
    if (source.url && ahead?.url === source.url) {
      const file = await ahead.file; // tải trước hỏng thì tải lại như thường
      if (id !== session) return;
      if (file) source = { name: source.name, data: file };
    }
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
    target.removeEventListener('touchmove', move);
  };
  const move = (e) => {
    if (!pinch || e.touches.length !== 2) return;
    e.preventDefault();
    pinch.ratio = distance(e.touches) / pinch.start;
    // xem trước ngay dưới ngón tay, render lại khi thả
    if (!book) zoomed().style.transform = `scale(${pinch.ratio})`;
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
    if (target === container) zoomed().style.transformOrigin = `${target.scrollLeft + pinch.x}px ${target.scrollTop + pinch.y}px`;
    else if (!book) zoomed().style.transformOrigin = `${pinch.x}px ${pinch.y}px`;
  }, { passive: true });
  target.addEventListener('touchend', (e) => {
    if (!pinch || e.touches.length) return;
    const { ratio, x, y } = pinch;
    reset();
    if (!engine) return;
    const left = target.scrollLeft;
    const top = target.scrollTop;
    const applied = engine.zoom(ratio);
    if (book) return;
    updatePan(target);
  });
  target.addEventListener('touchcancel', reset);

  // đổi khả năng kéo ngang khi cuộn đã dừng, tránh làm đứt quán tính
  if (book) return;
  let timer = 0;
  let drag = null;
  let frame = 0;
  const settle = () => {
    clearTimeout(timer);
    timer = setTimeout(() => (drag ? settle() : updatePan(target)), 200);
  };
  target.addEventListener('scroll', settle, { passive: true });

  // Khi trang rộng hơn màn hình (touch-action: none) thì tự cuộn: mỗi lần vuốt chỉ đi theo một trục
  const scrollAxis = (axis, delta) => {
    if (axis === 'x') target.scrollLeft -= delta;
    else target.scrollTop -= delta;
  };
  const stop = () => cancelAnimationFrame(frame);
  stopGlide.push(stop);
  target.addEventListener('touchstart', (e) => {
    stop();
    drag = null;
    if (e.touches.length !== 1 || !target.classList.contains('zoomed')) return;
    const { clientX: x, clientY: y } = e.touches[0];
    drag = { x, y, lastX: x, lastY: y, time: e.timeStamp, axis: null, speed: 0 };
  }, { passive: true });
  target.addEventListener('touchmove', (e) => {
    if (!drag || e.touches.length !== 1) return;
    const { clientX: x, clientY: y } = e.touches[0];
    if (!drag.axis) {
      if (Math.hypot(x - drag.x, y - drag.y) < 8) return;
      drag.axis = Math.abs(x - drag.x) > Math.abs(y - drag.y) ? 'x' : 'y';
    }
    const delta = drag.axis === 'x' ? x - drag.lastX : y - drag.lastY;
    scrollAxis(drag.axis, delta);
    drag.speed = delta / Math.max(1, e.timeStamp - drag.time); // px mỗi ms
    Object.assign(drag, { lastX: x, lastY: y, time: e.timeStamp });
  }, { passive: true });
  target.addEventListener('touchend', (e) => {
    if (!drag) return;
    const { axis, time } = drag;
    let { speed } = drag;
    drag = null;
    if (!axis || e.timeStamp - time > 80) return; // dừng tay rồi mới nhấc thì không trôi
    let last = performance.now();
    const glide = (now) => {
      const passed = Math.min(64, now - last);
      last = now;
      scrollAxis(axis, speed * passed);
      speed *= 0.95 ** (passed / 16);
      if (Math.abs(speed) > 0.02) frame = requestAnimationFrame(glide);
    };
    frame = requestAnimationFrame(glide);
  });
  target.addEventListener('touchcancel', () => { drag = null; });
}
attach(container);
attach($('comic'));

addEventListener('resize', () => {
  // Chỉ canh lại khi người dùng đang ở chế độ vừa khung
  if (engine === pdfEngine && atFit) applyPdfLayout();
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
