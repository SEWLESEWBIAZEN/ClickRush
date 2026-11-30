(() => {
  const durations = [5, 10, 15, 30, 60];
  const $ = (id) => document.getElementById(id);
  const els = { clicks: $('clickCount'), time: $('timeLeft'), cps: $('liveCps'), zone: $('clickZone'), title: $('zoneTitle'), hint: $('zoneHint'), result: $('resultStrip'), score: $('resultScore'), resultCps: $('resultCps'), personalBest: $('personalBest'), bestDisplay: $('bestDisplay'), bestClicks: $('bestClicks'), bestTrack: $('bestTrack'), rows: $('leaderRows'), toast: $('toast') };
  let duration = 10, clicks = 0, startedAt = 0, deadline = 0, timer = null, countdownTimer = null, state = 'idle', clickTimes = [], toastTimer;
  let history = load('clickrush:rounds', []);
  let bestByDuration = load('clickrush:bests', {});
  function load(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } }
  function save(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} }
  function fmt(n) { return String(n).padStart(3, '0'); }
  function cps(count, seconds) { return seconds ? count / seconds : 0; }
  function showToast(message) { els.toast.textContent = message; els.toast.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => els.toast.classList.remove('show'), 2200); }
  function updateStats() {
    els.clicks.textContent = fmt(clicks);
    const elapsed = state === 'running' ? Math.max(0, Math.min(duration, (performance.now() - startedAt) / 1000)) : 0;
    els.cps.textContent = state === 'running' ? cps(clicks, elapsed).toFixed(1) : '0.0';
  }
  function chooseDuration(value) {
    if (state === 'running' || state === 'countdown') reset();
    duration = value;
    document.querySelectorAll('[data-duration]').forEach(b => b.classList.toggle('selected', Number(b.dataset.duration) === duration));
    els.time.innerHTML = `${duration.toFixed(1)}<span class="stat-unit">s</span>`;
    els.result.classList.remove('show');
  }
  function reset() {
    clearInterval(timer); clearInterval(countdownTimer); timer = null; countdownTimer = null; state = 'idle'; clicks = 0; clickTimes = [];
    els.zone.classList.remove('running', 'finished');
    els.title.textContent = 'TAP TO START'; els.hint.textContent = 'CLICK · TAP · SPACE';
    els.time.innerHTML = `${duration.toFixed(1)}<span class="stat-unit">s</span>`;
    els.clicks.textContent = '000'; els.cps.textContent = '0.0'; els.result.classList.remove('show');
  }
  function begin() {
    if (state !== 'idle') return;
    state = 'countdown'; clicks = 0; clickTimes = []; let count = 3;
    els.zone.classList.add('running'); els.title.textContent = String(count); els.hint.textContent = 'GET READY'; els.result.classList.remove('show');
    countdownTimer = setInterval(() => {
      count--;
      if (count > 0) { els.title.textContent = String(count); return; }
      clearInterval(countdownTimer); countdownTimer = null;
      state = 'running'; startedAt = performance.now(); deadline = startedAt + duration * 1000;
      els.title.textContent = 'GO! KEEP CLICKING'; els.hint.textContent = 'FIND YOUR RHYTHM';
      timer = setInterval(tick, 50); tick();
    }, 700);
  }
  function tick() {
    const remaining = Math.max(0, deadline - performance.now());
    els.time.innerHTML = `${(remaining / 1000).toFixed(1)}<span class="stat-unit">s</span>`;
    updateStats();
    if (remaining <= 0) finish();
  }
  function registerClick() {
    if (state === 'idle') { begin(); return; }
    if (state !== 'running') return;
    const now = performance.now();
    if (now > deadline) { finish(); return; }
    clicks++; clickTimes.push(now); els.clicks.textContent = fmt(clicks);
    const elapsed = Math.max(.05, (now - startedAt) / 1000);
    els.cps.textContent = cps(clicks, elapsed).toFixed(1);
    els.zone.classList.remove('flash'); void els.zone.offsetWidth; els.zone.classList.add('flash');
  }
  function finish() {
    if (state !== 'running') return;
    clearInterval(timer); timer = null; state = 'finished';
    els.zone.classList.remove('running'); els.zone.classList.add('finished');
    els.title.textContent = 'ROUND COMPLETE'; els.hint.textContent = 'THAT WAS YOUR RUN';
    els.time.innerHTML = `0.0<span class="stat-unit">s</span>`;
    const score = cps(clicks, duration);
    const round = { clicks, duration, cps: Number(score.toFixed(2)), at: new Date().toISOString() };
    history.unshift(round); history = history.slice(0, 10); save('clickrush:rounds', history);
    const oldBest = Number(bestByDuration[duration] || 0); const isBest = score > oldBest;
    if (isBest) { bestByDuration[duration] = Number(score.toFixed(2)); save('clickrush:bests', bestByDuration); }
    els.score.textContent = `${clicks} CLICKS`;
    els.resultCps.textContent = `${score.toFixed(2)} CPS · ${duration}s round${isBest ? ' · NEW PERSONAL BEST!' : ''}`;
    const allBest = Math.max(0, ...Object.values(bestByDuration).map(Number));
    els.personalBest.textContent = `${allBest.toFixed(2)} CPS`;
    els.result.classList.add('show'); renderRecords();
    if (isBest) showToast('NEW PERSONAL BEST — NICE WORK!');
  }
  function renderRecords() {
    const allBest = Math.max(0, ...Object.values(bestByDuration).map(Number));
    els.bestDisplay.innerHTML = allBest ? `${allBest.toFixed(2)}<small> CPS</small>` : `—<small> CPS</small>`;
    const top = history[0]; els.bestClicks.textContent = top ? `${top.clicks} CLICKS / ${top.duration}S` : 'NO RECORD YET';
    els.bestTrack.style.width = `${Math.min(100, allBest / 15 * 100)}%`;
    const personalDurationBest = Number(bestByDuration[duration] || 0);
    els.personalBest.textContent = allBest ? `${allBest.toFixed(2)} CPS` : '—';
    const sorted = Object.entries(bestByDuration).map(([d, value]) => ({ duration: Number(d), cps: Number(value), clicks: Math.round(Number(value) * Number(d)) })).sort((a,b) => b.cps - a.cps).slice(0, 5);
    if (!sorted.length) { els.rows.innerHTML = '<div class="empty-leader">Your completed rounds will appear here.</div>'; return; }
    els.rows.innerHTML = sorted.map((r, i) => `<div class="leader-row"><span class="rank">#${String(i+1).padStart(2,'0')}</span><span class="player">YOU <span style="color:#7d8998;font-size:9px">· ${r.duration}s best</span></span><span style="color:var(--lime)">${r.cps.toFixed(2)}</span><span>${r.clicks}</span><span class="mode">PRACTICE</span></div>`).join('');
  }
  document.querySelectorAll('[data-duration]').forEach(b => b.addEventListener('click', () => chooseDuration(Number(b.dataset.duration))));
  els.zone.addEventListener('pointerdown', e => { e.preventDefault(); registerClick(); });
  document.addEventListener('keydown', e => {
    if (e.code !== 'Space' || e.repeat || ['INPUT','TEXTAREA','SELECT'].includes(document.activeElement?.tagName) || (document.activeElement?.tagName === 'BUTTON' && document.activeElement.id !== 'clickZone')) return;
    e.preventDefault(); registerClick();
  });
  $('resetBtn').addEventListener('click', reset);
  $('playAgain').addEventListener('click', reset);
  $('bottomPlay').addEventListener('click', () => { $('play').scrollIntoView({ behavior: 'smooth' }); reset(); setTimeout(() => els.zone.focus(), 350); });
  $('signInBtn').addEventListener('click', () => showToast('Account sign-in is planned for the next release.'));
  document.querySelector('.menu-btn').addEventListener('click', () => showToast('Navigation menu is available on desktop.'));
  renderRecords();
})();
