// Trang đọc: điều khiển chung cho PDF, truyện nén và sách chữ
import { load, save } from './drive.js';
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

const prefs = load('prefs', { paged: false, rtl: true, dark: false });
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
  viewer.scrollMode = prefs.paged ? 3 : 0;
  viewer.currentScaleValue = prefs.paged ? 'page-fit' : 'page-width';
}
const pdfEngine = {
  goto: (n) => { if (n >= 1 && n <= viewer.pagesCount) viewer.currentPageNumber = n; },
  turn: (step) => {
    const next = viewer.currentPageNumber + step;
    if (next < 1 || next > viewer.pagesCount) return false;
    viewer.currentPageNumber = next;
    return true;
  },
  zoom: (factor) => { viewer.currentScale = Math.min(5, Math.max(0.3, viewer.currentScale * factor)); },
  fit: applyPdfLayout,
  layout: applyPdfLayout,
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
      ? await openComic(file, $('comic'), { page, prefs, report: gated })
      : await openBook(file, $('book'), { page, location, prefs, report: gated, attach, dark: isDarkTheme });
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
  turn((e.key === 'ArrowRight') !== prefs.rtl ? 1 : -1);
}
document.addEventListener('keydown', onKey);

// Chạm giữa: ẩn/hiện thanh công cụ. Chế độ từng trang: chạm hai bên để lật.
// Vuốt để lật và chụm hai ngón để zoom. `target` là khung đọc hoặc tài liệu trong iframe của sách.
function attach(target) {
  const stage = $('stage');
  let swipe = null;
  let pinch = null;
  const distance = ([a, b]) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  // toạ độ trong iframe lệch so với màn hình, quy về toạ độ màn hình
  const screenX = (clientX) => clientX + (target.defaultView?.frameElement?.getBoundingClientRect().left ?? 0);

  if (target.nodeType === Node.DOCUMENT_NODE) target.addEventListener('keydown', onKey);
  target.addEventListener('click', (e) => {
    if (e.target.closest?.('a[href]') || String((target.defaultView ?? window).getSelection())) return;
    const box = stage.getBoundingClientRect();
    const x = (screenX(e.clientX) - box.left) / box.width;
    if (prefs.paged && (x < 0.3 || x > 0.7)) turn((x > 0.7) !== prefs.rtl ? 1 : -1);
    else toggleBars(!$('reader').classList.contains('immersive'));
  });
  target.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) {
      swipe = null;
      pinch = { start: distance(e.touches), ratio: 1 };
    } else if (e.touches.length === 1) {
      swipe = { x: e.touches[0].screenX, y: e.touches[0].screenY };
    }
  }, { passive: true });
  target.addEventListener('touchmove', (e) => {
    if (!pinch || e.touches.length !== 2) return;
    e.preventDefault();
    pinch.ratio = distance(e.touches) / pinch.start;
  }, { passive: false });
  target.addEventListener('touchend', (e) => {
    if (pinch) {
      if (e.touches.length) return;
      engine?.zoom(pinch.ratio);
      pinch = null;
      return;
    }
    // sách chữ tự xử lý vuốt; khi đang phóng to thì vuốt là để kéo trang
    if (!swipe || !prefs.paged || target.nodeType === Node.DOCUMENT_NODE || target.scrollWidth > target.clientWidth + 2) return;
    const dx = e.changedTouches[0].screenX - swipe.x;
    const dy = e.changedTouches[0].screenY - swipe.y;
    swipe = null;
    // Truyện phải→trái: vuốt sang phải là trang kế
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) turn((dx < 0) !== prefs.rtl ? 1 : -1);
  });
  target.addEventListener('touchcancel', () => { swipe = pinch = null; });
}
attach(container);
attach($('comic'));

addEventListener('resize', () => {
  // Chỉ canh lại khi người dùng đang ở chế độ vừa khung
  if (engine === pdfEngine && ['page-fit', 'page-width'].includes(viewer.currentScaleValue)) applyPdfLayout();
});

$('page').addEventListener('change', () => engine?.goto(Number($('page').value)));
$('zoomIn').onclick = () => engine?.zoom(1.15);
$('zoomOut').onclick = () => engine?.zoom(1 / 1.15);
$('fit').onclick = () => engine?.fit();

function renderPrefs() {
  $('mode').textContent = prefs.paged ? 'Từng trang' : 'Cuộn dọc';
  $('direction').textContent = prefs.rtl ? 'Phải → trái' : 'Trái → phải';
  document.body.classList.toggle('dark', prefs.dark);
}
function setPref(name) {
  prefs[name] = !prefs[name];
  save('prefs', prefs);
  renderPrefs();
}
$('mode').onclick = () => { setPref('paged'); engine?.layout(); };
$('direction').onclick = () => setPref('rtl');
$('dark').onclick = () => setPref('dark');
renderPrefs();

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
