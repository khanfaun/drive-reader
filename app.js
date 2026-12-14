// Điều hướng: #/ (trang chủ), #/f/<thư mục>, #/r/<thư mục>/<chương>
import * as drive from './drive.js';
import * as reader from './reader.js';
import { EXTENSIONS } from './formats.js';

const { load, save, meta } = drive;
const $ = (id) => document.getElementById(id);

let token = 0; // bỏ kết quả của lần điều hướng cũ
let chapters = [];
let chapterIndex = -1;
let folderId = null;
let localFile = null;

// progress: { [thư mục truyện]: { fileId, page, pages, series, chapter, time } }
const progress = load('progress', {});
const pages = load('pages', {}); // { [chương]: { page, pages } }
const library = load('library', []); // [{ id }]
const trail = load('trail', {}); // { [thư mục]: thư mục mà người dùng đã bấm vào nó từ đó }

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const title = (name) => name.replace(EXTENSIONS, '');
const nameOf = (id) => meta[id]?.name ?? 'Thư mục';

function show(view) {
  for (const id of ['browse', 'reader']) $(id).hidden = id !== view;
  if (view !== 'reader') reader.close();
  document.body.classList.toggle('reading', view === 'reader');
}

function errorText(error) {
  if (error.status === 403) return 'Bị từ chối: kiểm tra API key (giới hạn domain) và quyền chia sẻ.';
  if (error.status === 404) return 'Không thấy: thư mục cần chia sẻ "Bất kỳ ai có đường liên kết".';
  if (error.status === 400) return 'Yêu cầu không hợp lệ: API key có thể sai.';
  return `Lỗi: ${error.message}`;
}

// Chỉ tải ảnh bìa khi thẻ sắp hiện ra, tối đa 4 yêu cầu cùng lúc
const queue = [];
let running = 0;
function pump() {
  while (running < 4 && queue.length) {
    const card = queue.shift();
    if (!card.isConnected) continue;
    running++;
    drive.cover(card.dataset.id)
      .then((url) => url && addCover(card, url))
      .catch(() => {})
      .finally(() => { running--; pump(); });
  }
}
const observer = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    observer.unobserve(entry.target);
    queue.push(entry.target);
  }
  pump();
}, { rootMargin: '300px' });

function addCover(card, url) {
  const img = el('img', { alt: '', loading: 'lazy', referrerPolicy: 'no-referrer', src: url });
  img.onerror = () => img.remove();
  card.querySelector('.cover').append(img);
}

function folderCard(folder) {
  const card = el('a', { className: 'card', href: `#/f/${folder.id}` },
    el('div', { className: 'cover' }, el('span', { textContent: folder.name.slice(0, 1).toUpperCase() })),
    el('div', { className: 'name', textContent: folder.name }));
  card.dataset.id = folder.id;
  card.addEventListener('click', () => {
    const [, kind, from] = location.hash.split('/');
    if (kind === 'f') trail[folder.id] = from;
    else delete trail[folder.id]; // bấm từ trang chủ
    save('trail', trail);
  });
  observer.observe(card);
  return card;
}

function chapterRow(parent, file) {
  const read = pages[file.id];
  const state = !read ? '' : read.page >= read.pages ? 'Đã đọc' : position(read);
  const last = progress[parent]?.fileId === file.id;
  return el('a', { className: `row${read ? ' seen' : ''}${last ? ' last' : ''}`, href: `#/r/${parent}/${file.id}` },
    el('span', { textContent: title(file.name) }),
    el('small', { textContent: state }));
}

const position = (item) => (item.unit === '%' ? `${item.page}%` : `Trang ${item.page}/${item.pages}`);

function continueCard(seriesId, item) {
  return el('a', { className: 'resume', href: `#/r/${item.single ? '-' : seriesId}/${item.fileId}` },
    el('strong', { textContent: item.series }),
    el('span', { textContent: `${item.chapter} · ${position(item)}` }),
    el('b', { textContent: 'Đọc tiếp ▶' }));
}

function renderHome() {
  show('browse');
  document.title = 'Tủ truyện';
  $('heading').textContent = '';
  $('back').hidden = $('homeButton').hidden = true;
  $('filter').hidden = true;
  $('addForm').hidden = false;
  const recent = Object.entries(progress).sort((a, b) => b[1].time - a[1].time).slice(0, 8);
  const content = $('content');
  content.replaceChildren();
  if (recent.length) content.append(el('h2', { textContent: 'Đang đọc' }), el('div', { className: 'resumes' }, ...recent.map(([id, item]) => continueCard(id, item))));
  if (library.length) {
    content.append(el('h2', { textContent: 'Thư viện' }), el('div', { className: 'grid' }, ...library.map(({ id }) => folderCard({ id, name: nameOf(id) }))));
  }
  if (!recent.length && !library.length) content.append(el('p', { textContent: 'Dán link thư mục Google Drive chứa truyện để bắt đầu.' }));
}

async function renderFolder(id, mine) {
  show('browse');
  const heading = nameOf(id);
  document.title = heading;
  $('heading').textContent = ` › ${heading}`;
  $('back').hidden = $('homeButton').hidden = false;
  $('addForm').hidden = true;
  $('filter').hidden = false;
  $('filter').value = '';
  $('content').replaceChildren(el('p', { textContent: 'Đang tải...' }));
  try {
    const { folders, pdfs } = await drive.refresh(id);
    if (mine !== token) return;
    const content = $('content');
    content.replaceChildren();
    if (progress[id]) content.append(continueCard(id, progress[id]));
    if (folders.length) content.append(el('div', { className: 'grid' }, ...folders.map(folderCard)));
    if (pdfs.length) {
      content.append(el('h2', { textContent: `${pdfs.length} chương` }), el('div', { className: 'rows' }, ...pdfs.map((file) => chapterRow(id, file))));
    }
    if (!folders.length && !pdfs.length) content.append(el('p', { textContent: 'Thư mục không có thư mục con hoặc file truyện/sách nào.' }));
  } catch (error) {
    if (mine === token) $('content').replaceChildren(el('p', { textContent: errorText(error) }));
  }
}

const goChapter = (step) => {
  const next = chapters[chapterIndex + step];
  // replace để nút Back của điện thoại quay về danh sách chương, không lùi từng chương
  if (next) location.replace(`#/r/${folderId}/${next.id}`);
};

async function renderReader(parent, fileId, mine) {
  show('reader');
  folderId = parent;
  chapters = [];
  chapterIndex = -1;
  const single = parent === '-'; // mở lẻ một file
  $('toList').href = single ? '#/' : `#/f/${parent}`;
  $('chapters').replaceChildren();
  updateNav();
  // danh sách chương tải song song, không bắt trang đọc phải chờ
  const listing = single ? null : drive.list(parent).then(({ pdfs }) => {
    if (mine === token) setChapters(pdfs, fileId);
  });
  listing?.catch((error) => {
    if (mine === token) $('status').textContent = errorText(error);
  });
  checkedAt = 0;
  checking = null;

  const chapter = title(meta[fileId]?.name ?? 'Truyện');
  const series = single ? chapter : nameOf(parent);
  $('chapterName').textContent = single ? chapter : `${series} · ${chapter}`;
  document.title = chapter;

  const isLocal = fileId === 'local';
  const name = meta[fileId]?.name ?? 'truyen.pdf';
  const source = isLocal
    ? { name, data: localFile }
    : { name, url: drive.mediaUrl(fileId), headers: drive.resourceHeaders(fileId), size: () => drive.sizeOf(fileId) };
  const saved = pages[fileId];
  // đã đọc hết chương thì mở lại từ đầu
  const finished = saved && (saved.end ?? saved.page >= saved.pages);
  const resume = finished ? null : saved;
  const opening = reader.open(source, {
    id: isLocal ? null : fileId,
    page: resume?.page ?? 1,
    offset: resume?.offset ?? 0,
    location: resume?.cfi,
    progress(page, total, extra) {
      if (isLocal) return;
      pages[fileId] = { page, pages: total, ...extra };
      progress[single ? fileId : parent] = { fileId, page, pages: total, series, chapter, single, time: Date.now(), ...extra };
      save('pages', pages);
      save('progress', progress);
      if (page >= total) checkNewChapters(fileId, mine);
    },
    async edge(step) {
      if (step > 0 && !chapters[chapterIndex + 1]) await checkNewChapters(fileId, mine);
      if (mine === token) goChapter(step);
    },
  });
  await listing?.catch(() => {});
  if (mine !== token) return;
  checkNewChapters(fileId, mine);
  await opening;
  await checking;
  if (mine === token) preloadNext();
}

// Tải sẵn chương sau để chuyển chương không phải đợi
function preloadNext() {
  const next = chapters[chapterIndex + 1];
  if (next) reader.preload({ name: next.name, url: drive.mediaUrl(next.id), headers: drive.resourceHeaders(next.id), size: () => drive.sizeOf(next.id) });
}

function setChapters(list, fileId) {
  chapters = list;
  chapterIndex = list.findIndex((f) => f.id === fileId);
  $('chapters').replaceChildren(...list.map((f) => el('option', { value: f.id, textContent: title(f.name) })));
  $('chapters').value = fileId;
  updateNav();
}

// Đang ở chương cuối thì hỏi lại Drive xem có chương mới không (tối đa 30 giây một lần)
let checkedAt = 0;
let checking = null;
function checkNewChapters(fileId, mine) {
  if (folderId === '-' || chapterIndex < 0 || chapterIndex < chapters.length - 1) return checking;
  if (Date.now() - checkedAt < 30_000) return checking;
  checkedAt = Date.now();
  checking = drive.refresh(folderId)
    .then(({ pdfs }) => {
      if (mine !== token) return;
      setChapters(pdfs, fileId);
      preloadNext(); // chương mới vừa xuất hiện
    })
    .catch(() => {}); // mất mạng thì giữ danh sách cũ
  return checking;
}

function updateNav() {
  $('prev').disabled = chapterIndex <= 0;
  $('next').disabled = chapterIndex < 0 || chapterIndex >= chapters.length - 1;
  $('chapters').disabled = chapters.length === 0;
}

function route() {
  const mine = ++token;
  const [, kind, a, b] = location.hash.split('/');
  if (kind && a !== 'local' && b !== 'local' && !drive.apiKey()) {
    renderHome();
    $('keyDialog').showModal();
  } else if (kind === 'f' && a) renderFolder(a, mine);
  else if (kind === 'r' && b && (b !== 'local' || localFile)) renderReader(a, b, mine);
  else renderHome();
  scrollTo(0, 0);
}

$('addForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const link = drive.parseDriveLink($('link').value.trim());
  if (!link) return alert('Link không đúng dạng Google Drive.');
  if (!drive.apiKey()) return $('keyDialog').showModal();
  if (link.resourceKey) drive.remember(link.id, { resourceKey: link.resourceKey });
  try {
    const info = await drive.getInfo(link.id);
    drive.remember(link.id, { name: info.name });
    $('link').value = '';
    if (info.mimeType === 'application/vnd.google-apps.folder') {
      if (!library.some((item) => item.id === link.id)) library.push({ id: link.id });
      save('library', library);
      location.hash = `#/f/${link.id}`;
    } else location.hash = `#/r/-/${link.id}`;
  } catch (error) {
    alert(errorText(error));
  }
});
$('file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  localFile = file;
  meta.local = { name: file.name };
  e.target.value = '';
  if (location.hash === '#/r/-/local') route();
  else location.hash = '#/r/-/local';
});
$('filter').addEventListener('input', () => {
  const query = $('filter').value.trim().toLowerCase();
  for (const item of $('content').querySelectorAll('.card, .row')) item.hidden = !item.textContent.toLowerCase().includes(query);
});
$('back').onclick = () => {
  const id = location.hash.split('/')[2];
  let parent = trail[id] ?? meta[id]?.parent;
  // mất dấu thư mục cha: thư mục con thì vẫn quay về link tổng
  if (!parent && library.length === 1 && library[0].id !== id) parent = library[0].id;
  location.hash = parent ? `#/f/${parent}` : '#/';
};
$('refresh').onclick = () => { drive.clearCache(); route(); };
$('prev').onclick = () => goChapter(-1);
$('next').onclick = () => goChapter(1);
$('chapters').onchange = () => location.replace(`#/r/${folderId}/${$('chapters').value}`);
$('settings').onclick = () => { $('key').value = drive.apiKey() ?? ''; $('keyDialog').showModal(); };
$('keyDialog').addEventListener('close', () => {
  if ($('keyDialog').returnValue === 'save') {
    localStorage.setItem('driveApiKey', $('key').value.trim());
    drive.clearCache();
    route();
  }
  $('keyDialog').returnValue = '';
});

addEventListener('hashchange', route);
route();
