// ==UserScript==
// @name         知到智慧课程学习助手
// @namespace    local.zhihuishu.study
// @version      0.2.8
// @description  显示必学进度和本地时长，辅助正常播放与导航
// @match        https://ai-smart-course-student-pro.zhihuishu.com/learnPage/*
// @match        https://ai-smart-course-student-pro.zhihuishu.com/singleCourse/knowledgeStudy/*
// @run-at       document-idle
// @grant        none
// @noframes
// ==/UserScript==
(() => {
  'use strict';

  const selectors = {
    row: '.section-item-collapse-info',
    progress: '.collapse-info-progress .progress-text',
    progressBox: '.collapse-info-progress',
    rowTitle: '.section-item-collapse-title .title-text',
    title: '.point-title-text',
    group: '.el-collapse-item',
    closedHeader: ':scope > .el-collapse-item__header[aria-expanded="false"]',
    card: '[class*="card-container"]',
    cardTitle: '.video-title',
    cardStatus: '.finished-icon',
    videoIcon: '.icon-box.video',
    bookIcon: '.icon-box.book',
    player: '.video-player-wrapper video',
    dialog: 'dialog[open], [role="alertdialog"], [role="dialog"], [aria-modal="true"]'
  };
  const timing = { tick: 1000, settle: 250, load: 25000, confirm: 12000, endGrace: 5000, handoff: 180000 };
  const details = /^\/learnPage\/[^/]+\/[^/]+\/[^/]+\/?$/;
  const continuationKey = 'zhihuishu-study:continuation';
  const catalog = /^\/singleCourse\/knowledgeStudy\//;
  const visible = element => !!element && element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility === 'visible';

  const normalize = text => text.trim().replace(/\s+/g, ' ');
  const pointName = element => normalize(element.querySelector(selectors.rowTitle)?.textContent ??
    element.textContent.replace(/必学\s*\d+\s*[/／]\s*\d+\s*$/, ''));
  const scope = path => {
    const [, , course, , group] = path.split('/');
    return `${course}/${group}`;
  };

  function saveContinuation(data) {
    try {
      sessionStorage.setItem(continuationKey, JSON.stringify({ ...data, expires: Date.now() + timing.handoff }));
      return true;
    } catch {
      return false;
    }
  }

  function takeContinuation() {
    try {
      const data = JSON.parse(sessionStorage.getItem(continuationKey));
      sessionStorage.removeItem(continuationKey);
      return data?.expires >= Date.now() && details.test(location.pathname) &&
        scope(location.pathname) === scope(data.path) ? data : null;
    } catch {
      return null;
    }
  }

  const host = document.createElement('aside');
  host.style.cssText = 'position:fixed;top:18%;right:12px;z-index:2147483000;width:min(290px,calc(100vw - 24px));';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `
    <style>
      details{background:#fff;color:#163047;border:1px solid #b5c7d5;border-radius:12px;box-shadow:0 8px 24px #152d482b;padding:12px;font:14px/1.55 system-ui,sans-serif}
      summary{cursor:pointer;font-weight:700} p{margin:6px 0;overflow-wrap:anywhere}
      ul{padding-inline-start:20px;margin:8px 0 0;max-height:140px;overflow:auto}
      button{border:1px solid #8ca4b8;border-radius:6px;background:#eff6ff;color:inherit;padding:4px 10px;cursor:pointer}
      button:disabled{opacity:.55;cursor:default}
    </style>
    <details open><summary>知到学习助手</summary>
      <p id="title"></p><p id="clock"></p><p id="progress"></p><p id="coverage"></p>
      <p id="state" role="status"></p>
      <button id="start">开始</button> <button id="pause">暂停</button> <button id="stop">停止</button>
      <ul id="log" aria-label="运行日志"></ul>
    </details>`;
  document.body.append(host);
  const ui = Object.fromEntries([...root.querySelectorAll('[id]')].map(element => [element.id, element]));

  let mode = '停止';
  let status = '';
  let trackedPath = '';
  let elapsed = 0;
  let clockSample = null;
  let readyBy = 0;
  let queuedUpdate = 0;
  let pending = null;
  let lastPlayingVideo = null;
  let playAttempt = null;
  let completionLogged = false;
  let lastVideoTime = null;
  let lastAdvance = 0;
  let pausedAt = null;
  let reachedTail = false;
  let gatedPlayer = null;
  let reloadRequested = false;
  let continuation = takeContinuation();
  let refreshed = false;
  let opening = null;
  let endedAt = null;
  let playedToEnd = new Set(continuation?.played ?? []);
  let priorMedia = null;
  let reader = null;
  let selectedVideo = null;

  function log(message) {
    const item = document.createElement('li');
    item.textContent = `${new Date().toLocaleTimeString()} ${message}`;
    ui.log.prepend(item);
    while (ui.log.children.length > 12) ui.log.lastElementChild.remove();
  }

  function updateClock(now, active, foreground, video) {
    const previous = clockSample;
    const mediaTime = video && !video.paused && !video.seeking && !video.error
      ? video.currentTime : null;
    const rate = video?.playbackRate ?? 1;
    const src = video?.currentSrc;
    if (active && previous) {
      const wall = now - previous.now;
      if (foreground && previous.foreground && wall <= timing.tick * 3) {
        elapsed += wall;
      } else if (video && video === previous.video && src === previous.src &&
          mediaTime !== null && previous.mediaTime !== null && rate > 0 && rate === previous.rate) {
        const played = (mediaTime - previous.mediaTime) * 1000 / rate;
        if (played > 0 && played <= wall + 500) elapsed += Math.min(wall, played);
      }
    }
    clockSample = active ? { now, foreground, video, src, mediaTime, rate } : null;
    const seconds = Math.floor(elapsed / 1000);
    ui.clock.textContent = `本知识点本地时长 ${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
  }

  function setStatus(message, record = false) {
    if (message === status) return;
    status = message;
    ui.state.textContent = message;
    if (record) log(message);
  }

  function setMode(nextMode, message) {
    mode = nextMode;
    pending = null;
    opening = null;
    if (nextMode !== '运行') {
      continuation = null;
      try { sessionStorage.removeItem(continuationKey); } catch {}
    }
    clockSample = null;
    setStatus(message, true);
    ui.start.disabled = mode === '运行' || !details.test(location.pathname);
    ui.pause.disabled = mode !== '运行';
    ui.stop.disabled = mode === '停止';
  }

  function readRows() {
    return [...document.querySelectorAll(selectors.row)].map(element => {
      const label = element.querySelector(selectors.progress);
      const box = element.querySelector(selectors.progressBox);
      const value = label?.textContent ?? '';
      const match = value.match(/必学\s*(\d+)\s*[/／]\s*(\d+)/);
      const done = match ? Number(match[1]) : null;
      const total = match ? Number(match[2]) : null;
      const known = total > 0 && done <= total;
      const noRequired = (done === 0 && total === 0) || (!!box && !label && !box.firstElementChild && !box.textContent.trim());
      return { element, current: element.classList.contains('active'), done, total, known, noRequired,
        complete: known && done === total };
    });
  }

  function readCards() {
    return [...document.querySelectorAll(selectors.card)].flatMap(element => {
      const title = element.querySelector(selectors.cardTitle);
      const state = element.querySelector(selectors.cardStatus)?.textContent.trim() ?? '';
      return title && visible(element) ? [{
        element, title, state, current: element.classList.contains('active'),
        complete: state === '已完成', isVideo: !!element.querySelector(selectors.videoIcon),
        isReader: !!element.querySelector(selectors.bookIcon) || /\.(?:pptx?|pdf)$/i.test(title.textContent.trim())
      }] : [];
    });
  }

  function readPlayer() {
    const players = [...document.querySelectorAll(selectors.player)].filter(visible);
    return players.length === 1 && players[0].currentSrc ? players[0] : null;
  }

  function schedule() {
    if (queuedUpdate) return;
    queuedUpdate = window.setTimeout(() => {
      queuedUpdate = 0;
      update();
    }, timing.settle);
  }

  function navigate(element, kind, now, fromTitle) {
    pending = { kind, element, fromTitle, deadline: now + timing.load };
    if (kind !== 'point') pending.targetTitle = normalize(element.textContent);
    if (kind === 'video') {
      const player = readPlayer();
      pending.previousPlayer = player;
      pending.previousSrc = player?.currentSrc;
    }
    if (kind === 'point') {
      pending.targetTitle = pointName(element);
      saveContinuation({ kind, path: location.pathname, title: pending.targetTitle });
    }
    readyBy = now + timing.load;
    element.click();
    const message = { point: '正在打开下一个知识点', video: '正在切换视频资源', reader: '正在打开必学资料' };
    setStatus(message[kind], true);
  }

  function reloadProgress(path, title, total, verifyCard) {
    if (refreshed || !saveContinuation({
      kind: 'reload', path, title: normalize(title), played: [...playedToEnd], total, verifyCard
    })) return false;
    refreshed = true;
    reloadRequested = true;
    setStatus('正在刷新，核对平台保存的学习状态', true);
    location.reload();
    return true;
  }

  function revealPoint(element, now) {
    let header = null;
    for (let group = element.closest(selectors.group); group; group = group.parentElement?.closest(selectors.group)) {
      const closed = group.querySelector(selectors.closedHeader);
      if (closed) header = closed;
    }
    if (opening?.header === header || !visible(header)) {
      if (!opening) opening = { header, deadline: now + timing.load };
      return now < opening.deadline;
    }
    opening = { header, deadline: now + timing.load };
    header.click();
    log('已展开目录层级：' + normalize(header.textContent));
    return true;
  }

  function update() {
    const now = performance.now();
    const path = location.pathname;
    const inDetails = details.test(path);
    host.hidden = !inDetails && !catalog.test(path);
    if (path !== trackedPath) {
      if (trackedPath) playedToEnd.clear();
      trackedPath = path;
      elapsed = 0;
      clockSample = null;
      if (pending?.kind !== 'point') pending = null;
      opening = null;
      lastPlayingVideo = null;
      playAttempt = null;
      lastVideoTime = null;
      pausedAt = null;
      reachedTail = false;
      gatedPlayer = null;
      reloadRequested = false;
      endedAt = null;
      priorMedia = null;
      selectedVideo = null;
      reader = null;
      completionLogged = false;
      readyBy = now + timing.load;
    }
    ui.start.disabled = mode === '运行' || !inDetails;

    const rows = inDetails ? readRows() : [];
    const activeRows = rows.filter(row => row.current);
    const current = activeRows.length === 1 ? activeRows[0] : null;
    const title = inDetails ? document.querySelector(selectors.title)?.textContent.trim() : '';
    const knownRows = rows.filter(row => row.known);
    const complete = knownRows.filter(row => row.complete).length;
    ui.title.textContent = title || (inDetails ? '正在识别知识点' : '知识目录 · 请打开一个知识点');
    ui.progress.textContent = current?.known ?
      `平台必学 ${current.done}/${current.total} · 剩余时间未显示` : '平台必学进度暂不可读';
    ui.coverage.textContent = knownRows.length ?
      `已加载目录的完成情况 ${complete}/${knownRows.length}（${Math.round(100 * complete / knownRows.length)}%）` :
      '打开知识点后统计已加载目录';
    const foreground = document.visibilityState === 'visible' && document.hasFocus();
    const dialog = inDetails && [...document.querySelectorAll(selectors.dialog)].some(visible);
    const player = inDetails && mode === '运行' ? readPlayer() : null;
    updateClock(now, mode === '运行' && !!title && !dialog && (!!current || !!continuation), foreground, player);

    if (mode !== '运行') {
      if (!status) setStatus('已停止');
      return;
    }
    if (!inDetails) return setMode('暂停', '已离开知识点，请在详情页重新开始');
    if (dialog) return setMode('暂停', '检测到弹窗，请处理后再点开始');
    if (reloadRequested) return;
    if (continuation && title && normalize(title) !== continuation.title) {
      if (now >= readyBy) return setMode('暂停', '新页面与预期知识点不一致，请确认后再开始');
      return setStatus('正在确认导航目标');
    }
    const restored = continuation?.kind === 'reload' && !!title;
    if ((!current?.known && !current?.noRequired && !restored) || !title) {
      if (now >= readyBy) return setMode('暂停', '读取知识点超时，请检查页面');
      return setStatus('等待知识点与必学进度载入');
    }
    if (continuation?.kind === 'point' && current && normalize(title) === continuation.title) continuation = null;
    if (pending) {
      const player = pending.kind === 'video' ? readPlayer() : null;
      const changedPlayer = player && (player !== pending.previousPlayer || player.currentSrc !== pending.previousSrc);
      const matchingCards = pending.kind === 'point' ? [] :
        readCards().filter(card => normalize(card.title.textContent) === pending.targetTitle);
      const matchingCard = matchingCards.length === 1 ? matchingCards[0] : null;
      const arrived = pending.kind === 'point'
        ? title !== pending.fromTitle && (current?.element === pending.element || normalize(title) === pending.targetTitle)
        : matchingCard && (matchingCard.current || (matchingCard.isVideo && changedPlayer));
      if (arrived) {
        if (pending.kind === 'point') {
          try { sessionStorage.removeItem(continuationKey); } catch {}
        }
        if (pending.kind === 'video' && changedPlayer) {
          selectedVideo = { title: pending.targetTitle, player, src: player.currentSrc };
        }
        if (pending.kind === 'video' || pending.kind === 'reader') {
          refreshed = false;
          if (current?.known) continuation = null;
        }
        pending = null;
        lastPlayingVideo = null;
        playAttempt = null;
        lastVideoTime = null;
        pausedAt = null;
        reachedTail = false;
        gatedPlayer = null;
        endedAt = null;
      } else if (now >= pending.deadline) {
        return setMode('暂停', '切换未获页面确认，请手动检查');
      } else {
        return;
      }
    }
    if (current?.complete || current?.noRequired) {
      if (current.complete && !completionLogged) {
        log('平台已确认当前知识点的必学资源全部完成');
        completionLogged = true;
      }
      const index = rows.indexOf(current);
      const ordered = [...rows.slice(index + 1), ...rows.slice(0, index)];
      const next = ordered.find(row => row.known && !row.complete);
      if (!next) {
        if (ordered.some(row => !row.known && !row.noRequired)) {
          return setMode('暂停', '有目录项尚未读取到平台进度，请检查');
        }
        return setMode('停止', '已加载目录的必学资源全部完成');
      }
      if (!visible(next.element)) {
        if (!revealPoint(next.element, now)) return setMode('暂停', '展开下一知识点超时，请检查目录');
        return setStatus('正在展开下一知识点所在模块或单元');
      }
      opening = null;
      return navigate(next.element, 'point', now, title);
    }

    const cards = readCards();
    const total = current?.known ? current.total : continuation?.total;
    if (cards.length !== total) {
      if (now >= readyBy) return setMode('暂停', '资源列表与必学总数不一致，请手动选择资源');
      return setStatus('等待必学资源载入');
    }
    if (restored && continuation.verifyCard) {
      const confirmed = cards.some(card => card.complete && normalize(card.title.textContent) === continuation.verifyCard);
      if (!confirmed) {
        if (now >= readyBy) return setMode('暂停', '刷新后平台仍未标记视频完成，请检查原播放器');
        return setStatus('刷新后等待平台确认视频完成');
      }
      delete continuation.verifyCard;
    }
    const selectedCards = cards.filter(card => card.current);
    if (selectedVideo && (player !== selectedVideo.player || player.currentSrc !== selectedVideo.src)) {
      selectedVideo = null;
    }
    const playingCard = selectedVideo && cards.find(resource => resource.isVideo &&
      normalize(resource.title.textContent) === selectedVideo.title);
    const card = playingCard || (selectedCards.length === 1 ? selectedCards[0] : null);
    const nextVideo = () => {
      const index = cards.indexOf(card);
      const available = cards.filter((resource, position) =>
        resource.isVideo && !resource.complete && !playedToEnd.has(position));
      return available.find(resource => cards.indexOf(resource) > index) ?? available[0];
    };
    if (!card?.isVideo || card.complete || (restored && playedToEnd.has(cards.indexOf(card)))) {
      const next = nextVideo();
      if (next) {
        priorMedia = null;
        return navigate(next.title, 'video', now);
      }
      const nextReader = cards.find(resource => resource.isReader && !resource.complete);
      if (nextReader) {
        if (nextReader !== card) return navigate(nextReader.title, 'reader', now);
        if (reader?.title !== card.title) reader = { title: card.title, deadline: now + timing.confirm };
        if (now < reader.deadline) return setStatus('等待平台确认必学资料完成');
        if (reloadProgress(path, title, total)) return;
        return setMode('暂停', '平台尚未确认必学资料完成，请查看当前资料');
      }
      if (cards.some(resource => !resource.complete)) {
        return setMode('暂停', '还有必学资源未获平台确认，请检查');
      }
      if (status !== '资源已完成，等待平台更新知识点进度') readyBy = now + timing.confirm;
      if (now >= readyBy) {
        if (reloadProgress(path, title, total)) return;
        return setMode('暂停', '资源已完成，请从课程目录重新进入以载入知识点列表');
      }
      return setStatus('资源已完成，等待平台更新知识点进度');
    }
    const video = player;
    if (!video) {
      if (now >= readyBy) return setMode('暂停', '播放器加载超时，请检查当前资源');
      return setStatus('等待播放器载入');
    }
    if (priorMedia?.video === video && priorMedia.src === video.currentSrc && video.ended) {
      if (now >= readyBy) return setMode('暂停', '下一条视频未载入，请检查播放器');
      return setStatus('等待下一条视频替换播放器');
    }
    priorMedia = null;
    if (video.error) return setMode('暂停', '播放器报告错误，请检查后再开始');
    if (video.ended) {
      playedToEnd.add(cards.indexOf(card));
      const next = nextVideo();
      if (next) {
        log('视频自然结束，继续播放同一知识点的下一条视频');
        priorMedia = { video, src: video.currentSrc };
        return navigate(next.title, 'video', now);
      }
      endedAt ??= now;
      if (now - endedAt >= timing.confirm) {
        if (reloadProgress(path, title, total)) return;
        return setMode('暂停', '视频已结束，平台尚未确认资源完成');
      }
      return setStatus('视频已结束，等待平台确认完成');
    }
    endedAt = null;
    if (!video.paused) {
      reachedTail = Number.isFinite(video.duration) && video.duration > 0 &&
        !video.seeking && Math.abs(video.duration - video.currentTime) <= 3;
      pausedAt = null;
      gatedPlayer = null;
      if (lastPlayingVideo !== video || lastVideoTime !== video.currentTime) {
        lastPlayingVideo = video;
        lastVideoTime = video.currentTime;
        lastAdvance = now;
      }
      if (now - lastAdvance >= timing.load) {
        return setMode('暂停', '视频长时间无进度，请检查缓冲状态');
      }
      return setStatus(foreground ? '视频正常播放中' : '后台视频正常播放中');
    }
    if (gatedPlayer === video) {
      return setStatus('自动播放受限，请使用页面原播放器继续', true);
    }
    if (lastPlayingVideo === video) {
      pausedAt ??= now;
      if (reachedTail && !video.seeking) {
        if (now - pausedAt < timing.endGrace) return setStatus('视频接近结束，等待播放器和平台更新');
        if (reloadProgress(path, title, total, normalize(card.title.textContent))) return;
      }
      if (!foreground) return setStatus('后台播放器已暂停，等待原播放器恢复', true);
      return setStatus('播放器已暂停，请使用页面原播放器继续', true);
    }
    if (playAttempt === video) {
      if (now >= readyBy) return setMode('暂停', '播放启动超时，请使用平台播放器');
      return;
    }

    playAttempt = video;
    readyBy = now + timing.load;
    setStatus('尝试正常播放当前视频');
    video.play().catch(error => {
      if (mode !== '运行' || playAttempt !== video) return;
      if (error?.name === 'NotAllowedError') {
        gatedPlayer = video;
        setStatus('自动播放受限，请使用页面原播放器继续', true);
      } else {
        setMode('暂停', '播放器启动失败，请检查后再开始');
      }
    });
  }

  ui.start.onclick = () => {
    readyBy = performance.now() + timing.load;
    continuation = null;
    refreshed = false;
    playedToEnd.clear();
    reader = null;
    priorMedia = null;
    opening = null;
    endedAt = null;
    playAttempt = null;
    lastPlayingVideo = null;
    lastVideoTime = null;
    pausedAt = null;
    reachedTail = false;
    gatedPlayer = null;
    reloadRequested = false;
    setMode('运行', '已开始');
    update();
  };
  ui.pause.onclick = () => setMode('暂停', '已暂停助手');
  ui.stop.onclick = () => setMode('停止', '已停止助手');
  new MutationObserver(schedule).observe(document.body, {
    subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ['class', 'aria-expanded', 'aria-hidden', 'aria-modal', 'open', 'style']
  });
  document.addEventListener('seeking', event => {
    if (clockSample?.video === event.target) clockSample = null;
    if (lastPlayingVideo === event.target) reachedTail = false;
  }, true);
  for (const name of ['playing', 'pause', 'ended', 'error', 'loadedmetadata', 'visibilitychange']) {
    document.addEventListener(name, schedule, true);
  }
  for (const name of ['popstate', 'focus', 'blur']) window.addEventListener(name, schedule);
  window.setInterval(update, timing.tick);
  if (continuation && (continuation.kind === 'reload') === (continuation.path === location.pathname)) {
    refreshed = continuation.kind === 'reload';
    setMode('运行', '已接续连续播放');
  } else {
    setMode('停止', '已停止');
  }
  update();
})();
