const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const { join } = require('node:path');

const source = fs.readFileSync(join(__dirname, 'zhihuishu-study.user.js'), 'utf8');

function element(textContent = '') {
  const classes = new Set();
  return {
    textContent, style: {}, children: [], nodes: {}, clicks: 0, shown: true,
    classList: { contains: name => classes.has(name), add: name => classes.add(name), delete: name => classes.delete(name) },
    getClientRects() { return this.shown ? [{}] : []; },
    querySelector(selector) { return this.nodes[selector] ?? null; },
    click() { this.clicks++; this.onClick?.(); },
    prepend(child) { this.children.unshift(child); },
    get lastElementChild() { return { remove: () => this.children.pop() }; }
  };
}

function row(progress, active = false) {
  const item = element();
  item.nodes['.collapse-info-progress .progress-text'] = element(progress);
  if (active) item.classList.add('active');
  return item;
}

function card(title, status, active = false) {
  const item = element();
  item.nodes['.video-title'] = element(title);
  item.nodes['.finished-icon'] = element(status);
  item.nodes['.icon-box.video'] = element();
  if (active) item.classList.add('active');
  return item;
}

function setup(rows, cards = [], videos = [], options = {}) {
  const ui = Object.fromEntries(['title', 'clock', 'progress', 'coverage', 'state', 'start', 'pause', 'stop', 'log']
    .map(id => [id, { ...element(), id }]));
  const title = element(options.title ?? '第一知识点');
  const host = element();
  host.attachShadow = () => ({ querySelectorAll: () => Object.values(ui) });
  const location = { pathname: options.path ?? '/learnPage/course/point1/class', reloads: 0, reload() { this.reloads++; } };
  const storage = options.storage ?? new Map();
  const sessionStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key)
  };
  const dialogs = [];
  const selections = {
    '.section-item-collapse-info': rows,
    '[class*="card-container"]': cards,
    '.video-player-wrapper video': videos,
    'dialog[open], [role="alertdialog"], [role="dialog"], [aria-modal="true"]': dialogs
  };
  let tick;
  let time = 0;
  const document = {
    body: { append() {} },
    createElement: tag => tag === 'aside' ? host : element(),
    querySelector: () => title,
    querySelectorAll: selector => selections[selector],
    addEventListener() {},
    hasFocus: () => true,
    visibilityState: 'visible'
  };
  vm.runInNewContext(source, {
    location, document, sessionStorage, window: { setInterval: fn => { tick = fn; }, addEventListener() {} },
    performance: { now: () => time },
    MutationObserver: class { observe() {} },
    getComputedStyle: () => ({ visibility: 'visible' })
  });
  return { ui, title, location, document, dialogs, storage, advance(ms = 1000) { time += ms; tick(); } };
}

test('video end waits for platform completion and cannot trigger repeated navigation', () => {
  const current = row('必学 1 / 2', true);
  const complete = row('必学 1 / 1');
  const target = row('必学 0 / 1');
  const activeCard = card('视频', '38%', true);
  const video = Object.assign(element(), { currentSrc: 'fixture', ended: true, paused: true });
  const session = setup([current, complete, target], [card('资源', '已完成'), activeCard], [video]);
  session.ui.start.onclick();
  assert.match(session.ui.state.textContent, /等待平台确认/);
  assert.equal(target.clicks, 0);

  current.nodes['.collapse-info-progress .progress-text'].textContent = '必学 2/2';
  session.advance();
  session.advance();
  assert.equal(target.clicks, 1);
  assert.equal(complete.clicks, 0);
  current.classList.delete('active');
  target.classList.add('active');
  session.title.textContent = '第二知识点';
  session.location.pathname = '/learnPage/course/point2/class';
  session.advance();
  assert.match(session.ui.title.textContent, /第二知识点/);
  assert.match(session.ui.clock.textContent, /0 分 0 秒/);
});

test('selects a single unfinished video and recognizes the selected card', () => {
  const first = card('视频一', '已完成', true);
  const next = card('视频二', '38%');
  const video = Object.assign(element(), { currentSrc: 'fixture', paused: false, currentTime: 5 });
  const session = setup([row('必学 1/2', true)], [first, next], [video]);
  session.ui.start.onclick();
  assert.equal(next.nodes['.video-title'].clicks, 1);
  first.classList.delete('active');
  next.classList.add('active');
  session.advance();
  assert.match(session.ui.state.textContent, /正常播放/);
});

test('reports missing player and visible modal without navigating', () => {
  const current = row('必学 0/1', true);
  const next = row('必学 0/1');
  const session = setup([current, next], [card('视频', '0%', true)]);
  session.ui.start.onclick();
  session.advance(26000);
  assert.match(session.ui.state.textContent, /播放器加载超时/);
  assert.equal(next.clicks, 0);
  session.dialogs.push(element());
  session.ui.start.onclick();
  assert.match(session.ui.state.textContent, /检测到弹窗/);
});

test('stops on loaded completion and does not count hidden time before a player loads', () => {
  const completed = setup([row('必学 2/2', true)]);
  completed.ui.start.onclick();
  assert.match(completed.ui.state.textContent, /全部完成/);
  const session = setup([row('必学 0/1', true)], [card('视频', '0%', true)]);
  session.document.visibilityState = 'hidden';
  session.ui.start.onclick();
  session.advance();
  assert.match(session.ui.state.textContent, /等待播放器载入/);
  assert.match(session.ui.clock.textContent, /0 分 0 秒/);
});

test('natural ending starts the next unplayed video even if resource status has not caught up', () => {
  const first = card('视频一', '38%', true);
  const second = card('视频二', '');
  const done = card('视频三', '已完成');
  const video = Object.assign(element(), {
    currentSrc: 'first', ended: true, paused: true, currentTime: 60,
    play() { this.paused = false; return Promise.resolve(); }
  });
  const session = setup([row('必学 1/3', true)], [first, second, done], [video]);
  session.ui.start.onclick();
  assert.equal(second.nodes['.video-title'].clicks, 1);
  first.classList.delete('active');
  second.classList.add('active');
  session.advance();
  assert.match(session.ui.state.textContent, /等待下一条视频替换播放器/);
  video.ended = false;
  video.currentSrc = 'second';
  video.currentTime = 0;
  session.advance();
  session.advance();
  assert.match(session.ui.state.textContent, /正常播放/);
  assert.equal(first.nodes['.video-title'].clicks, 0);
  assert.equal(done.nodes['.video-title'].clicks, 0);
});

test('opens a reading resource and carries an explicit handoff to the next document', () => {
  const ready = card('本页课件.pptx', '');
  delete ready.nodes['.icon-box.video'];
  const book = card('教材', '已完成', true);
  delete book.nodes['.icon-box.video'];
  const current = row('必学 1/2', true);
  const next = row('必学 0/1');
  next.textContent = '第二知识点 必学 0/1';
  const before = setup([current, next], [ready, book]);
  before.ui.start.onclick();
  assert.equal(ready.nodes['.video-title'].clicks, 1);
  assert.equal(next.clicks, 0);
  book.classList.delete('active');
  ready.classList.add('active');
  before.advance();
  assert.match(before.ui.state.textContent, /等待平台确认必学资料/);
  ready.nodes['.finished-icon'].textContent = '已完成';
  current.nodes['.collapse-info-progress .progress-text'].textContent = '必学 2/2';
  before.advance();
  assert.equal(next.clicks, 1);

  const video = card('目标视频', '0%', true);
  const player = Object.assign(element(), {
    currentSrc: 'second', paused: true, ended: false, currentTime: 0,
    play() { this.paused = false; return Promise.resolve(); }
  });
  const after = setup([row('必学 0/1', true)], [video], [player], {
    title: '第二知识点', path: '/learnPage/course/point2/class', storage: before.storage
  });
  after.advance();
  assert.match(after.ui.state.textContent, /正常播放/);
  assert.equal(before.storage.size, 0);
});

test('refreshes stale completion once and never restarts an already played video after reload', () => {
  const first = card('视频一', '38%', true);
  const ended = Object.assign(element(), { currentSrc: 'first', paused: true, ended: true });
  const before = setup([row('必学 0/1', true)], [first], [ended]);
  before.ui.start.onclick();
  before.advance(13000);
  assert.equal(before.location.reloads, 1);

  const replay = Object.assign(element(), {
    currentSrc: 'first', paused: true, ended: false,
    play() { assert.fail('already played video restarted'); }
  });
  const after = setup([], [first], [replay], { storage: before.storage });
  after.advance(13000);
  assert.equal(after.location.reloads, 0);
  assert.match(after.ui.state.textContent, /未获平台确认/);
});

test('recognizes the newly loaded video when the platform leaves the book marked active', () => {
  const book = card('教材', '已完成', true);
  delete book.nodes['.icon-box.video'];
  const target = card('目标视频', '0%');
  const players = [];
  const session = setup([row('必学 1/2', true)], [book, target], players);
  session.ui.start.onclick();
  assert.equal(target.nodes['.video-title'].clicks, 1);
  players.push(Object.assign(element(), { currentSrc: 'target', paused: false, currentTime: 1 }));
  session.advance();
  assert.match(session.ui.state.textContent, /视频正常播放中/);
  assert.equal(target.nodes['.video-title'].clicks, 1);
});

test('in a hidden tab, skips empty-count rows and opens a new module then its nested unit once', () => {
  const current = row('必学 1/1', true);
  const optional = row('');
  delete optional.nodes['.collapse-info-progress .progress-text'];
  optional.nodes['.collapse-info-progress'] = element();
  const target = row('必学 0/1');
  target.nodes['.section-item-collapse-title .title-text'] = element('跨模块目标');
  target.shown = false;
  const outer = element('新模块');
  const inner = element('新单元');
  const outerHead = element('知识模块 新模块');
  const innerHead = element('知识单元 新单元');
  innerHead.shown = false;
  const headerSelector = ':scope > .el-collapse-item__header[aria-expanded="false"]';
  outer.parentElement = { closest: () => null };
  inner.parentElement = { closest: () => outer };
  outer.nodes[headerSelector] = outerHead;
  inner.nodes[headerSelector] = innerHead;
  target.closest = () => inner;

  const session = setup([current, optional, target]);
  session.document.visibilityState = 'hidden';
  session.ui.start.onclick();
  session.advance();
  assert.equal(outerHead.clicks, 1);
  assert.equal(innerHead.clicks, 0);
  delete outer.nodes[headerSelector];
  innerHead.shown = true;
  session.advance();
  session.advance();
  assert.equal(innerHead.clicks, 1);
  assert.equal(target.clicks, 0);
  delete inner.nodes[headerSelector];
  target.shown = true;
  session.advance();
  session.advance();
  assert.equal(target.clicks, 1);
  assert.equal(optional.clicks, 0);
  assert.match([...session.storage.values()][0], /跨模块目标/);
});

test('counts advancing media in a hidden tab and opens the next video after natural playback', () => {
  const current = card('视频一', '40%', true);
  const next = card('视频二', '0%');
  const video = Object.assign(element(), {
    currentSrc: 'first', currentTime: 10, paused: false, ended: false, playbackRate: 1
  });
  const session = setup([row('必学 0/2', true)], [current, next], [video]);
  session.document.visibilityState = 'hidden';
  session.ui.start.onclick();
  video.currentTime = 14;
  session.advance(4000);
  assert.match(session.ui.state.textContent, /后台视频正常播放中/);
  assert.match(session.ui.clock.textContent, /0 分 4 秒/);

  session.advance(5000);
  assert.match(session.ui.clock.textContent, /0 分 4 秒/);
  video.currentTime = 50;
  session.advance();
  assert.match(session.ui.clock.textContent, /0 分 4 秒/);
  video.ended = true;
  video.paused = true;
  session.advance();
  assert.equal(next.nodes['.video-title'].clicks, 1);
});

test('navigates from a hidden tab only after real point completion is shown', () => {
  const current = row('必学 0/1', true);
  const next = row('必学 0/1');
  const resource = card('当前视频', '90%', true);
  const video = Object.assign(element(), { currentSrc: 'first', currentTime: 30, ended: true, paused: true });
  const session = setup([current, next], [resource], [video]);
  session.document.visibilityState = 'hidden';
  session.ui.start.onclick();
  assert.equal(next.clicks, 0);
  current.nodes['.collapse-info-progress .progress-text'].textContent = '必学 1/1';
  session.advance();
  assert.equal(next.clicks, 1);
});

test('keeps the session through a background pause near the end and waits for confirmed completion', () => {
  const current = row('必学 0/1', true);
  const next = row('必学 0/1');
  const clip = card('视频', '90%', true);
  const video = Object.assign(element(), { currentSrc: 'src', duration: 60, currentTime: 59, paused: false, ended: false });
  const session = setup([current, next], [clip], [video]);
  session.document.visibilityState = 'hidden';
  session.ui.start.onclick();
  video.paused = true;
  session.advance();
  assert.match(session.ui.state.textContent, /接近结束/);
  session.advance(3000);
  assert.equal(next.clicks, 0);
  video.ended = true;
  session.advance();
  assert.match(session.ui.state.textContent, /等待平台确认/);
  current.nodes['.collapse-info-progress .progress-text'].textContent = '必学 1/1';
  session.advance();
  assert.equal(next.clicks, 1);
});

test('retains session while browser blocks autoplay and does not retry it in the background', async () => {
  let attempts = 0;
  const clip = card('视频', '0%', true);
  const video = Object.assign(element(), {
    currentSrc: 'src', currentTime: 0, paused: true,
    play() { attempts++; return Promise.reject({ name: 'NotAllowedError' }); }
  });
  const session = setup([row('必学 0/1', true)], [clip], [video]);
  session.document.visibilityState = 'hidden';
  session.ui.start.onclick();
  await Promise.resolve();
  session.advance(30000);
  assert.equal(attempts, 1);
  assert.match(session.ui.state.textContent, /自动播放受限/);
  video.paused = false;
  session.advance();
  assert.match(session.ui.state.textContent, /后台视频正常播放中/);
});

test('refreshes once for a tail pause and requires platform confirmation before continuing', () => {
  const current = row('必学 0/1', true);
  const next = row('必学 0/1');
  const clip = card('尾段视频', '0%', true);
  const video = Object.assign(element(), { currentSrc: 'src', duration: 60, currentTime: 59, paused: false, ended: false });
  const original = setup([current, next], [clip], [video]);
  original.document.visibilityState = 'hidden';
  original.ui.start.onclick();
  video.paused = true;
  original.advance();
  original.advance(6000);
  original.advance(6000);
  assert.equal(original.location.reloads, 1);
  assert.equal(next.clicks, 0);

  const restored = setup([current, next], [clip], [video], { storage: original.storage });
  restored.document.visibilityState = 'hidden';
  assert.match(restored.ui.state.textContent, /等待平台确认/);
  assert.equal(next.clicks, 0);
  current.nodes['.collapse-info-progress .progress-text'].textContent = '必学 1/1';
  restored.advance();
  assert.equal(next.clicks, 1);
});
