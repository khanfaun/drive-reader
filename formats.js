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

export async function openComic(file, host, { page, report }) {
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
  const list = strip(host, nodes, { page, report });
  for (const node of nodes) node.addEventListener('load', () => {
    node.classList.add('loaded');
    list.settle();
  });
  return {
    ...list,
    destroy() {
      list.destroy();
      urls.forEach(URL.revokeObjectURL);
    },
  };
}

// PDF: mỗi trang là một canvas vừa đúng bề ngang màn hình, cuộn hoàn toàn bằng trình duyệt
export async function openPdf(doc, host, { page, report }) {
  const first = (await doc.getPage(1)).getViewport({ scale: 1 });
  const nodes = Array.from({ length: doc.numPages }, (_, i) => {
    const node = Object.assign(document.createElement('div'), { className: 'sheet' });
    node.style.aspectRatio = `${first.width} / ${first.height}`;
    node.setAttribute('aria-label', `Trang ${i + 1}`);
    return node;
  });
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
    if (busy || closed) return;
    const wanted = [0, 1, 2, 3, -1].map((d) => current - 1 + d).filter((i) => nodes[i]);
    const next = wanted.find((i) => !failed.has(i) && Number(nodes[i].dataset.width ?? 0) !== targetWidth(nodes[i]));
    if (next === undefined) return;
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
    report,
    resized: () => pump(),
    view(n) {
      current = n;
      release();
      pump();
    },
  });
  return {
    ...list,
    destroy() {
      closed = true;
      list.destroy();
      doc.destroy();
    },
  };
}

// Dải trang cuộn dọc: nhớ trang, zoom
function strip(host, nodes, { page, report, view = () => {}, resized = () => {} }) {
  // zoom đổi bề ngang của khối chứa trang, không đụng vào khung cuộn
  const sheets = Object.assign(document.createElement('div'), { className: 'pages' });
  sheets.append(...nodes);
  host.replaceChildren(sheets);
  let current = Math.min(Math.max(1, page), nodes.length);
  let zoom = 1;
  let anchored = true; // giữ đúng trang cho tới khi người dùng chạm vào

  const place = () => { host.scrollTop = current === 1 ? 0 : nodes[current - 1].offsetTop; };
  const goto = (n) => {
    current = Math.min(Math.max(1, n), nodes.length);
    anchored = true;
    place();
    view(current);
    report(current, nodes.length);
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
    sheets.style.transform = `scale(${from})`;
    sheets.getBoundingClientRect(); // buộc trình duyệt ghi nhận điểm bắt đầu
    sheets.style.transition = 'transform .2s ease-out';
    sheets.style.transform = `scale(${to})`;
    timer = setTimeout(done, 210);
  };
  const zoomAt = (factor, x = host.clientWidth / 2, y = host.clientHeight / 2) => {
    const released = stretch(factor) * zoom; // cỡ đang hiện ngay lúc thả tay
    apply(factor, x, y);
    resized();
    if (released < zoom - 0.001) {
      origin(x, y);
      animate(released / zoom, 1, endPreview);
    }
  };
  // Chạm đúp: phóng to quanh chỗ chạm, chạm đúp lần nữa thì về vừa màn hình
  const toggleZoom = (x, y) => {
    if (timer) return;
    anchored = false;
    const factor = zoom > 1.01 ? 1 / zoom : 2.2;
    origin(x, y);
    animate(1, factor, () => {
      apply(factor, x, y);
      resized();
    });
  };
  const release = () => { anchored = false; };
  const onScroll = () => {
    if (anchored) return;
    const line = host.scrollTop + host.clientHeight / 2;
    let low = 0;
    let high = nodes.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (nodes[mid].offsetTop <= line) low = mid;
      else high = mid - 1;
    }
    // chạm đáy thì tính là trang cuối
    const next = host.scrollTop + host.clientHeight >= host.scrollHeight - 4 ? nodes.length : low + 1;
    if (next === current) return;
    current = next;
    view(current);
    report(current, nodes.length);
  };
  const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
  events.forEach((type) => host.addEventListener(type, release, { passive: true }));
  host.addEventListener('scroll', onScroll, { passive: true });

  setZoom(1);
  goto(current);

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
