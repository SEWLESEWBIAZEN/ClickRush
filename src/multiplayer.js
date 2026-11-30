(() => {
  const $ = id => document.getElementById(id);
  if (typeof io !== 'function') return;
  const socket = io({ transports: ['websocket', 'polling'] });
  const el = { status: $('multiStatus'), name: $('playerName'), duration: $('liveDuration'), join: $('joinMatch'), leave: $('leaveMatch'), arena: $('liveArena'), timer: $('liveTimer'), title: $('liveArenaTitle'), hint: $('liveArenaHint'), click: $('liveClickButton'), standings: $('liveStandings'), count: $('liveCount'), result: $('liveResult'), foot: $('multiFootnote'), createRoom: $('createRoom'), roomCode: $('roomCode'), joinRoom: $('joinRoom'), startRoom: $('startRoom'), roomInfo: $('roomInfo') };
  let matchId = null, phase = 'idle', seq = 0, pendingClicks = 0, flushTimer = null, deadline = 0, countdownInterval = null, timerInterval = null, mySocketId = null, inputMethod = 'mouse';
  const setStatus = (text, online = false) => { el.status.querySelector('span').textContent = text; el.status.classList.toggle('online', online); };
  function setPhase(next) {
    phase = next;
    const inQueue = next === 'queued'; const inGame = next === 'running';
    el.join.hidden = inQueue || next === 'countdown' || inGame;
    el.leave.hidden = !inQueue;
    el.join.disabled = !socket.connected || next === 'countdown' || inGame;
    el.click.disabled = !inGame;
    el.arena.classList.toggle('live-running', inGame);
  }
  function resetArena(title = 'READY TO COMPETE?', hint = 'JOIN A MATCH TO PLAY WITH OTHER PEOPLE') {
    clearInterval(countdownInterval); clearInterval(timerInterval); clearInterval(flushTimer); flushTimer = null;
    pendingClicks = 0; seq = 0; matchId = null; setPhase('idle');
    el.timer.textContent = '—'; el.title.textContent = title; el.hint.textContent = hint;
    el.click.textContent = 'CLICK TO SCORE ↗'; el.result.hidden = true;
  }
  function renderStandings(rows) {
    el.count.textContent = `${rows.length} / 16`;
    if (!rows.length) { el.standings.innerHTML = '<div class="live-empty">Waiting for players…</div>'; return; }
    el.standings.innerHTML = rows.map(p => `<div class="live-player ${p.id === mySocketId ? 'is-you' : ''}"><span class="live-rank">${String(p.rank).padStart(2,'0')}</span><span class="live-player-name">${escapeHtml(p.name)}${p.id === mySocketId ? ' <em>YOU</em>' : ''}</span><strong>${p.score}</strong><i class="${p.connected ? 'connected' : ''}"></i></div>`).join('');
  }
  function escapeHtml(value) { return String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
  function flushBatch() {
    if (!pendingClicks || !matchId || phase !== 'running') return;
    const count = Math.min(5, pendingClicks); pendingClicks -= count; seq++;
    socket.emit('game:input_batch', { matchId, seq, count, inputMethod });
    if (pendingClicks) flushBatch();
  }
  function clickForScore(method) {
    if (phase !== 'running') return;
    inputMethod = method; pendingClicks++;
    if (!flushTimer) flushTimer = setTimeout(() => { flushTimer = null; flushBatch(); }, 70);
  }
  function beginClock(endsAt) {
    clearInterval(countdownInterval);
    deadline = endsAt; setPhase('running'); el.title.textContent = 'GO! KEEP CLICKING'; el.hint.textContent = 'EVERY VALID CLICK COUNTS';
    const tick = () => { const left = Math.max(0, deadline - Date.now()); el.timer.textContent = (left / 1000).toFixed(1) + 's'; if (!left) { setPhase('validating'); el.title.textContent = 'TIME — VALIDATING'; el.hint.textContent = 'FINAL SCORES ARE BEING CHECKED'; flushBatch(); } };
    clearInterval(timerInterval); timerInterval = setInterval(tick, 50); tick();
  }
  socket.on('connect', () => { mySocketId = socket.id; setStatus('SERVER ONLINE', true); el.join.disabled = false; socket.emit('player:hello', { name: getSavedPlayerName(), sessionToken: getSessionToken() }); });
  socket.on('disconnect', () => { setStatus('RECONNECTING'); el.join.disabled = true; if (phase === 'running') { el.hint.textContent = 'CONNECTION LOST — RECONNECTING'; } });
  socket.on('player:ready', data => { mySocketId = data.id; try { localStorage.setItem('clickrush:session-token', data.sessionToken); } catch {} socket.emit('match:reconnect'); el.createRoom.disabled = false; el.joinRoom.disabled = false; });
  socket.on('matchmaking:queued', data => { setPhase('queued'); el.title.textContent = 'FINDING PLAYERS'; el.hint.textContent = `QUEUE POSITION ${data.position} · UP TO ${data.maxPlayers} PLAYERS`; el.foot.textContent = 'Searching for opponents with the same round duration…'; });
  socket.on('matchmaking:left', () => resetArena());
  socket.on('match:found', data => { matchId = data.matchId; renderStandings(data.players.map((p,i) => ({...p, rank:i+1}))); setPhase('countdown'); el.title.textContent = 'MATCH FOUND'; el.hint.textContent = `ROOM ${data.matchId} · ${data.players.length} PLAYERS`; el.foot.textContent = `Match ${data.matchId} · ${data.duration}-second round`; });
  socket.on('match:countdown', data => { matchId = data.matchId; setPhase('countdown'); const tick = () => { const n = Math.max(0, Math.ceil((data.startsAt - Date.now()) / 1000)); el.timer.textContent = n ? `${n}` : 'GO'; el.title.textContent = n ? 'GET READY' : 'STARTING'; }; tick(); clearInterval(countdownInterval); countdownInterval = setInterval(tick, 100); });
  socket.on('match:started', data => { matchId = data.matchId; el.result.hidden = true; beginClock(data.endsAt); });
  socket.on('match:standings', data => { if (data.matchId === matchId) renderStandings(data.standings); });
  socket.on('game:input_rejected', data => { el.hint.textContent = data.reason || 'INPUT REJECTED'; });
  socket.on('match:state', data => { matchId = data.matchId; if (data.state === 'running') beginClock(data.endsAt); });
  socket.on('match:finished', data => {
    clearInterval(timerInterval); clearInterval(countdownInterval); flushBatch(); setPhase('finished'); el.timer.textContent = '0.0s'; el.title.textContent = 'MATCH COMPLETE'; el.hint.textContent = 'FINAL STANDINGS';
    const mine = data.results.find(r => r.playerId === mySocketId);
    const winner = data.results[0];
    el.result.hidden = false;
    el.result.innerHTML = `<div><span class="section-kicker">YOUR RESULT</span><strong>${mine ? `#${mine.rank} · ${mine.score} CLICKS` : 'RESULT UNAVAILABLE'}</strong><small>${mine ? `${mine.cps.toFixed(2)} CPS` : ''}</small></div><div><span class="section-kicker">WINNER</span><strong>${winner ? `${escapeHtml(winner.name)} · ${winner.score}` : '—'}</strong><small>${data.persistence === 'postgresql' ? 'SAVED TO DATABASE' : 'DEVELOPMENT MODE · NOT PERSISTED'}</small></div><button id="playLiveAgain">PLAY AGAIN ↗</button>`;
    $('playLiveAgain').addEventListener('click', () => { resetArena(); el.join.click(); });
    el.foot.textContent = data.persistence === 'postgresql' ? 'Final result saved to PostgreSQL.' : 'Final result is available for this server session only. Configure PostgreSQL for permanent history.';
  });
  socket.on('room:created', data => {
    el.roomCode.value = data.roomCode; el.roomInfo.textContent = `ROOM ${data.roomCode} · SHARE THIS CODE WITH FRIENDS`;
    el.startRoom.hidden = false; el.startRoom.disabled = true; renderStandings(data.players.map((p,i)=>({...p,rank:i+1})));
    el.title.textContent = 'PRIVATE ROOM CREATED'; el.hint.textContent = 'WAITING FOR YOUR OPPONENTS';
    setPhase('idle');
  });
  socket.on('room:updated', data => {
    el.roomInfo.textContent = `ROOM ${data.roomCode} · ${data.players.length}/16 PLAYERS`;
    el.startRoom.hidden = false; el.startRoom.disabled = data.players.length < 2;
    renderStandings(data.players.map((p,i)=>({...p,rank:i+1})));
  });
  socket.on('match:cancelled', data => { resetArena('MATCH CANCELLED', data.reason || 'Not enough players. Try again.'); });
  socket.on('match:error', data => { resetArena('NO MATCH FOUND', data.message || 'Try again.'); });
  el.join.addEventListener('click', () => { el.result.hidden = true; socket.emit('player:hello', { name: getSavedPlayerName(), sessionToken: getSessionToken() }); socket.emit('matchmaking:join', { name: el.name.value, duration: Number(el.duration.value) }); });
  el.leave.addEventListener('click', () => socket.emit('matchmaking:leave'));
  el.click.addEventListener('pointerdown', e => { e.preventDefault(); clickForScore(e.pointerType === 'touch' ? 'touch' : 'mouse'); });
  document.addEventListener('keydown', e => { if (e.code !== 'Space' || e.repeat || phase !== 'running') return; const active = document.activeElement; if (active && ['INPUT','TEXTAREA','SELECT'].includes(active.tagName)) return; if (active?.closest?.('#liveArena')) { e.preventDefault(); clickForScore('keyboard'); } });
  el.createRoom?.addEventListener('click', () => { el.result.hidden = true; socket.emit('room:create', { duration: Number(el.duration.value) }); });
  el.joinRoom?.addEventListener('click', () => { socket.emit('room:join', { roomCode: el.roomCode.value }); });
  el.startRoom?.addEventListener('click', () => socket.emit('room:start'));
  function getSessionToken() { try { return localStorage.getItem('clickrush:session-token') || ''; } catch { return ''; } }
  function getSavedPlayerName() { try { return localStorage.getItem('clickrush:player-name') || el.name.value; } catch { return el.name.value; } }
  resetArena();
})();
