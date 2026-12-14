import { around, writer } from './snapshot.js';
// Truyện nén (CBZ/CBR/CB7/CBT/ZIP/RAR/7z) và sách chữ (EPUB/MOBI/AZW3/FB2)
const ARCHIVE = 'https://cdn.jsdelivr.net/npm/libarchive.js@2.0.2/dist';
const FOLIATE = 'https://cdn.jsdelivr.net/gh/johnfactotum/foliate-js@78914aef4466eb960965702401634c2cb348e9b1';

export const EXTENSIONS = /\.(pdf|cbz|cbr|cb7|cbt|zip|rar|7z|epub|mobi|azw3?|fbz|fb2|fb2\.zip)$/i;
export function kindOf(name) {
  if (/\.(epub|mobi|azw3?|fbz|fb2|fb2\.zip)$/i.test(name)) return 'book';
  if (/\.(cbz|cbr|cb7|cbt|zip|rar|7z)$/i.test(name)) return 'comic';
  return 'pdf';
}

const collator = new Intl.Collator('vi', { numeric: true, sensitivity: 'base' });

export async function openComic(file, host, { page, offset, report, id }) {
  const { Archive } = await import(`${ARCHIVE}/libarchive.js`);
  Archive.init({
    // Worker khác domain phải bọc qua blob
    getWorker: () => new Worker(URL.createObjectURL(new Blob([`import "${ARCHIVE}/worker-bundle.js";`], { type: 'text/javascript' })), { type: 'module' }),
  });
  const archive = await Archive.open(file);
  let entries;
  try {
    await archive.extractFiles();
    entries = await archive.getFilesArray();
  } finally {
    archive.close?.();
  }
  const images = entries
    .map(({ file: f, path }) => ({ file: f, path: path + f.name }))
    .filter(({ path }) => /\.(jpe?g|png|gif|webp|avif|bmp)$/i.test(path) && !/__MACOSX|(^|\/)\./.test(path))
    .sort((a, b) => collator.compare(a.path, b.path));
  if (!images.length) throw new Error('Không có ảnh nào trong file nén.');

  const urls = images.map(({ file: f }) => URL.createObjectURL(f));
  const nodes = urls.map((src, i) => Object.assign(document.createElement('img'), { src, alt: `Trang ${i + 1}`, loading: 'lazy' }));
  const saver = await writer(id);
  let current = page;
  const snap = later(async () => {
    if (!saver) return;
    try {
      await saver.prune(current);
      for (const number of around(current, nodes.length)) {
        if (!saver.have.has(number)) await saver.put(number, images[number - 1].file);
      }
      await saver.info({
        total: nodes.length,
        ratios: nodes.map((node) => (node.naturalWidth ? `${node.naturalWidth} / ${node.naturalHeight}` : '2 / 3')),
      });
    } catch (error) {
      console.warn(error);
    }
  });
  const list = strip(host, nodes, {
    page,
    offset,
    report,
    view(n) {
      current = n;
      snap.run();
    },
    moved: () => snap.postpone(),
  });
  for (const node of nodes) node.addEventListener('load', () => {
    node.classList.add('loaded');
    list.settle();
  });
  return {
    ...list,
    destroy() {
      snap.stop();
      list.destroy();
      urls.forEach(URL.revokeObjectURL);
    },
  };
}

function sheet(ratio, number, url) {
  const node = Object.assign(document.createElement('div'), { className: 'sheet' });
  node.style.aspectRatio = ratio;
  node.setAttribute('aria-label', `Trang ${number}`);
  if (url) node.append(Object.assign(new Image(), { src: url, alt: '' }));
  return node;
}

// Chỉ lưu khi người đọc dừng lại một lúc, để không làm khựng lúc đang lướt
function later(task) {
  let timer = 0;
  const stop = () => { clearTimeout(timer); timer = 0; };
  const run = () => {
    stop();
    timer = setTimeout(() => { timer = 0; task(); }, 500);
  };
  // còn đang lướt thì lùi lại, chỉ chụp khi đã đứng yên nửa giây
  return { run, stop, postpone: () => { if (timer) run(); } };
}

// Xem tạm bằng ảnh đã lưu trong khi file đang tải
export function openSnapshot(host, snapshot, { page, offset, report }) {
  const nodes = Array.from({ length: snapshot.total }, (_, i) => sheet(snapshot.ratios[i] ?? snapshot.ratios[page - 1], i + 1, snapshot.urls.get(i + 1)));
  return strip(host, nodes, { page, offset, report });
}

// PDF: mỗi trang là một canvas vừa đúng bề ngang màn hình, cuộn hoàn toàn bằng trình duyệt
export async function openPdf(loading, host, { page, offset, report, id, snapshot }) {
  // có ảnh đã lưu thì dựng trang ngay, file PDF tải sau
  let doc = null;
  let nodes;
  if (snapshot) {
    nodes = Array.from({ length: snapshot.total }, (_, i) => sheet(snapshot.ratios[i] ?? snapshot.ratios[page - 1], i + 1, snapshot.urls.get(i + 1)));
  } else {
    doc = await loading;
    const first = (await doc.getPage(1)).getViewport({ scale: 1 });
    nodes = Array.from({ length: doc.numPages }, (_, i) => sheet(`${first.width} / ${first.height}`, i + 1));
  }
  const saver = await writer(id);
  let current = 1;
  let busy = false;
  let closed = false;
  const failed = new Set();
  const targetWidth = (node) => Math.round(node.clientWidth * Math.min(devicePixelRatio || 1, 3));

  async function draw(index) {
    const node = nodes[index];
    const pdfPage = await doc.getPage(index + 1);
    if (closed) return;
    const base = pdfPage.getViewport({ scale: 1 });
    // chỉnh đúng tỉ lệ thật của trang; trang nằm phía trên thì bù lại vị trí cuộn
    const before = node.offsetHeight;
    const above = node.offsetTop + before <= host.scrollTop;
    node.style.aspectRatio = `${base.width} / ${base.height}`;
    if (above) host.scrollTop += node.offsetHeight - before;
    list.settle();
    const width = targetWidth(node);
    // điện thoại ít RAM: giới hạn số điểm ảnh mỗi trang
    const scale = Math.min(width / base.width, Math.sqrt(4_000_000 / (base.width * base.height)));
    const viewport = pdfPage.getViewport({ scale });
    const canvas = Object.assign(document.createElement('canvas'), { width: Math.floor(viewport.width), height: Math.floor(viewport.height) });
    await pdfPage.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    if (closed) return;
    if (node.firstChild) node.firstChild.width = 0;
    node.replaceChildren(canvas);
    node.dataset.width = width;
    pdfPage.cleanup();
  }

  // Vẽ lần lượt: trang đang xem, rồi vài trang sau (vẽ sẵn) và một trang trước
  async function pump() {
    if (busy || closed || !doc) return;
    const wanted = [0, 1, 2, 3, -1].map((d) => current - 1 + d).filter((i) => nodes[i]);
    const next = wanted.find((i) => !failed.has(i) && Number(nodes[i].dataset.width ?? 0) !== targetWidth(nodes[i]));
    if (next === undefined) {
      if (saver && around(current, nodes.length).some((n) => !saver.have.has(n))) snap.run();
      return;
    }
    busy = true;
    try {
      await draw(next);
    } catch (error) {
      failed.add(next);
      if (!closed) console.warn(error);
    }
    busy = false;
    pump();
  }

  const jpeg = (canvas) => new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  // Lưu ảnh trang đang đọc và 2 trang kế
  const snap = later(async () => {
    if (!saver || busy || closed || !doc) return;
    const at = current;
    busy = true;
    try {
      await saver.prune(at);
      for (const number of around(at, nodes.length)) {
        if (closed || current !== at) break;
        if (saver.have.has(number)) continue;
        let canvas = nodes[number - 1].querySelector('canvas');
        const temporary = !canvas;
        if (temporary) {
          const pdfPage = await doc.getPage(number);
          const base = pdfPage.getViewport({ scale: 1 });
          const viewport = pdfPage.getViewport({ scale: Math.min(1200, targetWidth(nodes[0])) / base.width });
          nodes[number - 1].style.aspectRatio = `${base.width} / ${base.height}`;
          list.settle();
          canvas = Object.assign(document.createElement('canvas'), { width: Math.floor(viewport.width), height: Math.floor(viewport.height) });
          await pdfPage.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
        }
        const blob = await jpeg(canvas);
        if (temporary) canvas.width = 0;
        if (blob) await saver.put(number, blob);
        await saver.info({ total: nodes.length, ratios: nodes.map((node) => node.style.aspectRatio) });
      }
    } catch (error) {
      if (!closed) console.warn(error);
    }
    busy = false;
    pump();
  });

  // trả bộ nhớ của các trang đã đi xa
  function release() {
    nodes.forEach((node, i) => {
      const ahead = i - (current - 1);
      if ((ahead >= -2 && ahead <= 4) || !node.firstChild) return;
      node.firstChild.width = 0;
      node.replaceChildren();
      delete node.dataset.width;
    });
  }

  const list = strip(host, nodes, {
    page,
    offset,
    report,
    resized: () => pump(),
    moved: () => snap.postpone(),
    view(n) {
      current = n;
      release();
      pump();
    },
  });
  if (!doc) {
    loading.then((ready) => {
      if (closed) return ready.destroy();
      doc = ready;
      pump();
    }).catch(() => {}); // lỗi tải được báo ở trang đọc
  }
  return {
    ...list,
    destroy() {
      closed = true;
      snap.stop();
      list.destroy();
      doc?.destroy();
    },
  };
}

// Dải trang cuộn dọc: nhớ trang, zoom
function strip(host, nodes, { page, offset = 0, report, view = () => {}, moved = () => {}, resized = () => {} }) {
  // zoom đổi bề ngang của khối chứa trang, không đụng vào khung cuộn
  const sheets = Object.assign(document.createElement('div'), { className: 'pages' });
  sheets.append(...nodes);
  host.replaceChildren(sheets);
  let current = Math.min(Math.max(1, page), nodes.length);
  let zoom = 1;
  let anchored = true; // giữ đúng trang cho tới khi người dùng chạm vào

  // offset: đã cuộn tới đâu bên trong trang (tính theo chiều cao trang)
  let within = offset;
  const place = () => {
    const node = nodes[current - 1];
    host.scrollTop = current === 1 && !within ? 0 : node.offsetTop + within * node.offsetHeight;
  };
  const atEnd = () => host.scrollTop + host.clientHeight >= host.scrollHeight - 4;
  // trang đang đọc là trang ở mép trên, nơi mắt đang nhìn tới
  const locate = () => {
    let low = 0;
    let high = nodes.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (nodes[mid].offsetTop <= host.scrollTop + 1) low = mid;
      else high = mid - 1;
    }
    return low;
  };
  let saving = 0;
  const remember = () => {
    clearTimeout(saving);
    saving = 0;
    if (anchored) return;
    const index = locate();
    const node = nodes[index];
    within = node.offsetHeight ? (host.scrollTop - node.offsetTop) / node.offsetHeight : 0;
    report(index + 1, nodes.length, { offset: Math.round(within * 1000) / 1000, end: atEnd() });
  };
  const goto = (n) => {
    current = Math.min(Math.max(1, n), nodes.length);
    within = 0;
    anchored = true;
    place();
    view(current);
    report(current, nodes.length, { offset: 0, end: false });
  };
  const smallest = matchMedia('(pointer: coarse)').matches ? 1 : 0.5;
  const clamp = (value) => Math.min(4, Math.max(smallest, value));
  const setZoom = (value) => {
    zoom = clamp(value);
    sheets.style.width = `calc(min(100%, 900px) * ${zoom})`;
    host.classList.toggle('zoomed', zoom > 1.01);
  };
  let timer = 0; // hiệu ứng đang chạy
  const endPreview = () => {
    clearTimeout(timer);
    timer = 0;
    sheets.style.transform = sheets.style.transformOrigin = sheets.style.transition = '';
  };
  const origin = (x, y) => {
    const frame = host.getBoundingClientRect();
    const box = sheets.getBoundingClientRect();
    sheets.style.transformOrigin = `${x - (box.left - frame.left)}px ${y - (box.top - frame.top)}px`;
  };
  // đang thu nhỏ quá cỡ vừa màn hình thì cho co thêm một chút (tối đa 15%) rồi nảy lại
  const stretch = (ratio) => {
    const wanted = zoom * ratio;
    if (wanted >= smallest) return clamp(wanted) / zoom;
    return (smallest * Math.max(0.85, 1 - (1 - wanted / smallest) * 0.4)) / zoom;
  };
  // xem trước khi đang chụm; x, y tính từ góc trên trái của khung đọc
  const preview = (ratio, x, y) => {
    if (!sheets.style.transform) origin(x, y);
    sheets.style.transform = `scale(${stretch(ratio)})`;
  };
  // Phóng quanh điểm (x, y): điểm trên trang đang ở đó phải nằm yên sau khi phóng
  const apply = (factor, x, y) => {
    endPreview();
    anchored = false;
    const line = host.scrollTop + y;
    let node = nodes[0];
    for (const item of nodes) {
      if (item.offsetTop > line) break;
      node = item;
    }
    const frame = host.getBoundingClientRect();
    const before = node.getBoundingClientRect();
    if (!before.width || !before.height) return setZoom(zoom * factor);
    const fx = (x - (before.left - frame.left)) / before.width;
    const fy = (y - (before.top - frame.top)) / before.height;
    setZoom(zoom * factor);
    const after = node.getBoundingClientRect();
    host.scrollLeft += after.left - frame.left + fx * after.width - x;
    host.scrollTop += after.top - frame.top + fy * after.height - y;
  };
  const animate = (from, to, done) => {
    sheets.style.transform = from;
    sheets.getBoundingClientRect(); // buộc trình duyệt ghi nhận điểm bắt đầu
    sheets.style.transition = 'transform .2s ease-out';
    sheets.style.transform = to;
    timer = setTimeout(done, 210);
  };
  const zoomAt = (factor, x = host.clientWidth / 2, y = host.clientHeight / 2) => {
    const released = stretch(factor) * zoom; // cỡ đang hiện ngay lúc thả tay
    apply(factor, x, y);
    resized();
    if (released < zoom - 0.001) {
      origin(x, y);
      animate(`scale(${released / zoom})`, 'scale(1)', endPreview);
    }
  };
  // Chạm đúp: phóng to quanh chỗ chạm, chạm đúp lần nữa thì đi ngược đúng đường cũ
  let memo = null; // vị trí cuộn trước và sau lần phóng to
  const toggleZoom = (x, y) => {
    if (timer) return;
    anchored = false;
    const zoomedIn = zoom > 1.01;
    const index = locate();
    const line = host.scrollTop + y;
    const node = nodes.slice(index).reverse().find((item) => item.offsetTop <= line) ?? nodes[index];
    const before = node.getBoundingClientRect();
    if (!zoomedIn) {
      const from = { left: host.scrollLeft, top: host.scrollTop };
      apply(2.2, x, y);
      memo = { from, left: host.scrollLeft, top: host.scrollTop };
    } else {
      // chưa kéo đi đâu thì trả về đúng vị trí cũ
      const back = memo && Math.abs(host.scrollLeft - memo.left) < 3 && Math.abs(host.scrollTop - memo.top) < 3 ? memo.from : null;
      apply(1 / zoom, x, y);
      if (back) Object.assign(host, { scrollLeft: back.left, scrollTop: back.top });
      memo = null;
    }
    const after = node.getBoundingClientRect();
    if (!after.width) return resized();
    const box = sheets.getBoundingClientRect();
    const scale = before.width / after.width;
    const moveX = before.left - box.left - scale * (after.left - box.left);
    const moveY = before.top - box.top - scale * (after.top - box.top);
    sheets.style.transformOrigin = '0 0';
    animate(`translate(${moveX}px, ${moveY}px) scale(${scale})`, 'none', () => {
      endPreview();
      resized();
      remember();
    });
  };
  const release = () => { anchored = false; };
  const onScroll = () => {
    moved();
    if (anchored) return;
    const index = locate();
    if (index + 1 !== current) {
      current = index + 1;
      view(current);
    }
    // lưu vị trí khi cuộn chậm lại, không ghi liên tục
    if (!saving) saving = setTimeout(remember, 250);
  };
  // thoát app / chuyển app khác thì lưu ngay
  const flush = () => remember();
  addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', flush);
  const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
  events.forEach((type) => host.addEventListener(type, release, { passive: true }));
  host.addEventListener('scroll', onScroll, { passive: true });

  setZoom(1);
  place();
  view(current);
  report(current, nodes.length, { offset: within, end: false });

  return {
    goto,
    settle: () => { if (anchored) place(); },
    turn: (step) => {
      const next = current + step;
      if (next < 1 || next > nodes.length) return false;
      goto(next);
      return true;
    },
    zoom: zoomAt,
    toggleZoom,
    preview,
    endPreview,
    destroy() {
      if (saving) remember(); // đóng chương khi còn thay đổi chưa lưu
      removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', flush);
      endPreview();
      events.forEach((type) => host.removeEventListener(type, release));
      host.removeEventListener('scroll', onScroll);
      host.replaceChildren();
      host.classList.remove('zoomed');
    },
  };
}

export async function openBook(file, host, { page, location, report, attach, dark }) {
  await import(`${FOLIATE}/view.js`);
  const view = document.createElement('foliate-view');
  host.replaceChildren(view);
  let size = 100;
  let isDark = dark();

  const style = () => view.renderer.setStyles?.(`
    html { color-scheme: ${isDark ? 'dark' : 'light'}; font-size: ${size}% !important; }
    body { color: ${isDark ? '#ddd' : '#111'} !important; background: transparent !important; line-height: 1.6; }
    a { color: ${isDark ? '#8ab4f8' : '#1a56c4'} !important; }
  `);

  view.addEventListener('load', (e) => attach(e.detail.doc));
  view.addEventListener('relocate', (e) => {
    const percent = Math.min(100, Math.max(1, Math.round((e.detail.fraction ?? 0) * 100)));
    report(percent, 100, { cfi: e.detail.cfi, unit: '%' });
  });
  try {
    await view.open(file);
    // lật trang để đi hết được mọi phần của sách bằng vuốt/chạm
    if (!view.isFixedLayout) view.renderer.setAttribute('flow', 'paginated');
    style();
    await view.init({ lastLocation: location });
    if (!location && page > 1) await view.goToFraction(page / 100);
  } catch (error) {
    view.remove();
    throw error;
  }

  return {
    goto: (n) => view.goToFraction(Math.min(100, Math.max(0, n)) / 100),
    turn: (step) => {
      if (step > 0 ? view.renderer.atEnd : view.renderer.atStart) return false;
      if (step > 0) view.next();
      else view.prev();
      return true;
    },
    zoom: (factor) => { size = Math.min(220, Math.max(70, Math.round(size * factor))); style(); },
    theme: () => { isDark = dark(); style(); },
    destroy() {
      view.close();
      view.remove();
    },
  };
}
