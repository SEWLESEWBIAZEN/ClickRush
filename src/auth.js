(() => {
  const $ = id => document.getElementById(id);
  const form = $('authForm');
  if (!form) return;
  let mode = 'register';
  const feedback = $('authFeedback');
  const token = () => { try { return localStorage.getItem('clickrush:session-token') || ''; } catch { return ''; } };
  const setMode = next => {
    mode = next;
    $('authTitle').textContent = mode === 'register' ? 'Create your ClickRush account' : 'Welcome back, player';
    $('authMessage').textContent = mode === 'register' ? 'Save your player identity and access your competition history across sessions.' : 'Sign in to continue with your saved player profile.';
    $('authName').hidden = mode === 'login';
    $('authSubmit').textContent = mode === 'register' ? 'CREATE ACCOUNT ↗' : 'SIGN IN ↗';
    $('authToggle').textContent = mode === 'register' ? 'I ALREADY HAVE AN ACCOUNT' : 'CREATE A NEW ACCOUNT';
    $('authPassword').autocomplete = mode === 'register' ? 'new-password' : 'current-password';
    feedback.textContent = '';
  };
  $('authToggle').addEventListener('click', () => setMode(mode === 'register' ? 'login' : 'register'));
  form.addEventListener('submit', async event => {
    event.preventDefault(); feedback.textContent = 'PLEASE WAIT…';
    const payload = { email: $('authEmail').value, password: $('authPassword').value, name: $('authName').value };
    try {
      const response = await fetch(`/api/auth/${mode}`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Authentication failed.');
      localStorage.setItem('clickrush:session-token', data.sessionToken);
      if (data.player?.name) localStorage.setItem('clickrush:player-name', data.player.name);
      feedback.textContent = 'ACCOUNT READY — RELOADING YOUR PLAYER SESSION…';
      location.reload();
    } catch (error) { feedback.textContent = error.message; }
  });
  async function loadProfile() {
    if (!token()) return;
    try {
      const response = await fetch('/api/me', { headers:{Authorization:`Bearer ${token()}`} });
      const data = await response.json();
      if (!response.ok) { if (response.status === 401) localStorage.removeItem('clickrush:session-token'); throw new Error(data.error || 'Profile unavailable.'); }
      $('authForm').hidden = true;
      const box = $('profileSummary'); box.hidden = false;
      $('accountTitle').textContent = 'Your player profile';
      $('accountMessage').textContent = 'Your account is connected to your persistent ClickRush identity.';
      box.innerHTML = `<strong>${escapeHtml(data.player.name)}</strong><div>${escapeHtml(data.player.email)}</div><div class="profile-stats"><span>Matches: <b>${data.stats.matchesPlayed}</b></span><span>Total clicks: <b>${data.stats.totalClicks}</b></span></div><button type="button" id="signOut" class="multi-leave" style="margin-top:16px">SIGN OUT</button>`;
      $('signOut').addEventListener('click', async () => { try { await fetch('/api/auth/logout', { method:'POST', headers:{Authorization:`Bearer ${token()}`} }); } finally { localStorage.removeItem('clickrush:session-token'); localStorage.removeItem('clickrush:player-name'); location.reload(); } });
    } catch (error) { feedback.textContent = error.message; }
  }
  function escapeHtml(value) { return String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
  if (localStorage.getItem('clickrush:player-name')) $('authName').value = localStorage.getItem('clickrush:player-name');
  loadProfile();
})();
