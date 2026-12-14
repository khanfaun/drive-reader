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

export async function openComic(file, host, { page, prefs, report }) {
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
  host.replaceChildren(...nodes);

  let current = Math.min(Math.max(1, page), nodes.length);
  let zoom = 1;
  let anchored = true; // giữ đúng trang trong lúc ảnh phía trên còn đang tải

  const place = () => {
    nodes.forEach((node, i) => node.classList.toggle('current', i === current - 1));
    if (prefs.paged) host.scrollTo(0, 0);
    else host.scrollTop = nodes[current - 1].offsetTop;
  };
  const goto = (n) => {
    current = Math.min(Math.max(1, n), nodes.length);
    anchored = true;
    if (prefs.paged) nodes[current - 1].loading = 'eager';
    place();
    report(current, nodes.length);
  };
  const layout = () => {
    host.classList.toggle('paged', prefs.paged);
    goto(current);
  };
  const setZoom = (value) => {
    zoom = Math.min(4, Math.max(0.5, value));
    host.style.setProperty('--zoom', zoom);
  };

  for (const node of nodes) node.addEventListener('load', () => {
    node.classList.add('loaded');
    if (anchored && !prefs.paged) place();
  });
  const release = () => { anchored = false; };
  const onScroll = () => {
    if (prefs.paged || anchored) return;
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
    if (next !== current) report((current = next), nodes.length);
  };
  const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
  events.forEach((type) => host.addEventListener(type, release, { passive: true }));
  host.addEventListener('scroll', onScroll, { passive: true });

  setZoom(1);
  layout();

  return {
    goto,
    layout,
    turn: (step) => {
      const next = current + step;
      if (next < 1 || next > nodes.length) return false;
      goto(next);
      return true;
    },
    zoom: (factor) => setZoom(zoom * factor),
    fit: () => setZoom(1),
    destroy() {
      events.forEach((type) => host.removeEventListener(type, release));
      host.removeEventListener('scroll', onScroll);
      host.replaceChildren();
      urls.forEach(URL.revokeObjectURL);
    },
  };
}

export async function openBook(file, host, { page, location, prefs, report, attach, dark }) {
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
  const layout = () => view.renderer.setAttribute('flow', prefs.paged ? 'paginated' : 'scrolled');

  view.addEventListener('load', (e) => attach(e.detail.doc));
  view.addEventListener('relocate', (e) => {
    const percent = Math.min(100, Math.max(1, Math.round((e.detail.fraction ?? 0) * 100)));
    report(percent, 100, { cfi: e.detail.cfi, unit: '%' });
  });
  try {
    await view.open(file);
    if (!view.isFixedLayout) layout();
    style();
    await view.init({ lastLocation: location });
    if (!location && page > 1) await view.goToFraction(page / 100);
  } catch (error) {
    view.remove();
    throw error;
  }

  return {
    goto: (n) => view.goToFraction(Math.min(100, Math.max(0, n)) / 100),
    layout: () => { if (!view.isFixedLayout) layout(); },
    turn: (step) => {
      if (step > 0 ? view.renderer.atEnd : view.renderer.atStart) return false;
      if (step > 0) view.next();
      else view.prev();
      return true;
    },
    zoom: (factor) => { size = Math.min(220, Math.max(70, Math.round(size * factor))); style(); },
    fit: () => { size = 100; style(); },
    theme: () => { isDark = dark(); style(); },
    destroy() {
      view.close();
      view.remove();
    },
  };
}
