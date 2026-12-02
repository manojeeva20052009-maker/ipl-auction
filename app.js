(() => {
  'use strict';

  const SEASONS = window.IPL_AUCTION_SEASONS || {};
  const DEFAULT_TIMER = 18;
  const POOL_PAGE_SIZE = 24;

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => [...document.querySelectorAll(sel)];
  const round2 = (n) => Math.round(n * 100) / 100;

  function formatCr(n, withHtml = true) {
    const val = Number(n || 0);
    if (val > 0 && val < 1) {
      const lakhs = Math.round(val * 100);
      return withHtml ? `₹ ${lakhs} <i>L</i>` : `₹${lakhs} L`;
    }
    return withHtml ? `₹ ${val.toFixed(2)} <i>Cr</i>` : `₹${val.toFixed(2)} Cr`;
  }

  function formatShortPurse(n) {
    return `₹${Number(n || 0).toFixed(2)} Cr`;
  }

  function getInitials(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return 'IPL';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  const state = {
    mode: 'mega',
    season: null,
    teams: [],
    players: [],
    activeCategory: 'ALL',
    currentPlayerId: null,
    hasBids: false,
    currentBid: 2,
    increment: 0.2,
    leadingTeamIdx: -1,
    paused: false,
    timer: DEFAULT_TIMER,
    timerHandle: null,
    autoBidHandle: null,
    autoMaxValuation: 0,
    activity: [],
    activeView: 'room',
    selectedSquadShort: 'CSK',
    poolPage: 1,
    filters: {
      search: '',
      status: 'all',
      role: 'all',
      set: 'all',
      country: 'all',
      base: 'all',
      team: 'all',
    },
    // Multiplayer & Solo session state
    serverAvailable: false,
    netMode: 'solo', // 'solo' | 'multiplayer'
    roomCode: null,
    clientId: null,
    isHost: true,
    myName: 'Auction Host',
    myTeam: 'HOST', // 'HOST' | 'SPECTATOR' | 'CSK'..'LSG'
    eventSource: null,
    participants: [],
    passedTeams: [],
    chat: [
      {
        id: 'welcome',
        sender: 'Room System',
        teamShort: 'IPL',
        text: 'Welcome to Boundary! Play Solo vs AI or open Rooms to host for friends.',
      },
    ],
  };

  function getSeasonKey(mode) {
    return mode === 'mini' ? '2026' : '2025';
  }

  function computeTeamStats(team) {
    const squad = [...team.retained, ...team.bought];
    const overseasCount = squad.filter((p) => p.overseas).length;
    return {
      ...team,
      squad,
      squadCount: squad.length,
      overseasCount,
    };
  }

  function getTeam(idx) {
    return state.teams[idx] || null;
  }

  function getPlayerById(id) {
    return state.players.find((p) => p.id === id) || null;
  }

  function defaultIncrementFor(basePrice) {
    if (basePrice <= 0.5) return 0.05;
    if (basePrice <= 1.25) return 0.1;
    return 0.2;
  }

  function loadSeason(mode) {
    const key = getSeasonKey(mode);
    const src = SEASONS[key];
    if (!src) {
      toast('Season dataset missing');
      return;
    }
    state.mode = mode;
    state.season = src;
    state.teams = src.teams.map((t) => ({
      ...t,
      purse: round2(t.initialPurse),
      spent: 0,
      retained: t.retained.map((r) => ({ ...r })),
      bought: [],
    }));
    state.players = src.players.map((p, idx) => ({
      ...p,
      lotNo: idx + 1,
      status: 'available',
      soldTo: null,
      soldPrice: null,
    }));
    state.activeCategory = 'ALL';
    state.passedTeams = [];
    state.activity = [
      {
        type: 'system',
        teamShort: 'IPL',
        teamColor: '#d5fa63',
        teamBg: '#252d1d',
        title: `${src.title} initialized`,
        subtitle: `${state.players.length} players · ${src.venue}`,
        amount: `₹${src.purseCap} Cr cap`,
        time: 'Now',
      },
    ];
    state.paused = false;
    state.selectedSquadShort = state.teams[0]?.short || 'CSK';
    state.poolPage = 1;
    resetFilters(false);
    populateDynamicFilterOptions();

    const first = getQueuePlayers()[0] || state.players[0];
    nominatePlayer(first ? first.id : null, false);
    updateSeasonChrome();
    renderAll();
  }

  function applyRemoteState(remote) {
    if (!remote) return;
    const prevPlayerId = state.currentPlayerId;
    const prevMode = state.mode;

    state.netMode = 'multiplayer';
    state.roomCode = remote.code;
    state.mode = remote.mode;
    state.season = remote.season;
    state.teams = remote.teams;
    state.players = remote.players;
    state.activeCategory = remote.activeCategory;
    state.currentPlayerId = remote.currentPlayerId;
    state.hasBids = remote.hasBids;
    state.currentBid = remote.currentBid;
    state.increment = remote.increment;
    state.leadingTeamIdx = remote.leadingTeamIdx;
    state.paused = remote.paused;
    state.timer = remote.timer;
    state.passedTeams = remote.passedTeams || [];
    state.activity = remote.activity || [];
    state.participants = remote.participants || [];
    state.chat = remote.chat || [];

    const me = state.participants.find((p) => p.id === state.clientId);
    if (me) {
      state.myName = me.name;
      state.myTeam = me.teamShort;
      state.isHost = me.isHost;
    }

    if (prevMode !== remote.mode || !$('#filterSet').options.length || $('#filterSet').options.length <= 1) {
      populateDynamicFilterOptions();
    }
    if ($('#autoBid').checked !== Boolean(remote.aiFill)) {
      $('#autoBid').checked = Boolean(remote.aiFill);
    }

    updateSeasonChrome();
    updateTimerUI();
    renderAll();

    if (prevPlayerId !== state.currentPlayerId) {
      // Clear sold modal cleanly when room moves to next player
      $('#soldModal').classList.remove('open');
    }
  }

  function updateSeasonChrome() {
    const s = state.season;
    if (!s) return;
    const isMega = s.format === 'mega';
    const formatText = isMega ? 'Mega Auction' : 'Mini Auction';

    $('#sidebarSeasonTitle').textContent = `IPL ${s.year}`;
    $('#sidebarFormatSub').textContent = `${formatText} · ₹${s.purseCap} Cr`;
    $('#breadcrumbSeason').textContent = `IPL ${s.year} · ${formatText}`;
    $('#seasonBadgeText').textContent = `IPL ${s.year}`;
    $('#auctionTypeLabel').textContent = formatText.toUpperCase();
    $('#venueLabel').textContent = s.venue.toUpperCase();
    $('#footerLabel').textContent =
      state.netMode === 'multiplayer'
        ? `LIVE MULTIPLAYER · ROOM ${state.roomCode} · IPL ${s.year}`
        : `SOLO / LOCAL MODE · IPL ${s.year} ${formatText.toUpperCase()}`;
    $('#navPoolCount').textContent = state.players.length;
    $('#rulesCardTitle').textContent = `${formatText} Rules`;
    $('#rulesCardDesc').textContent = isMega
      ? `Build an 18–25 player squad within ₹120 Cr (max 8 overseas). Marquee sets & RTM active.`
      : `Fill remaining squad slots up to 25 (max 8 overseas) from ₹125 Cr cap budgets.`;

    $('#pauseBtn').innerHTML = state.paused ? '▶ <span>Resume auction</span>' : 'Ⅱ <span>Pause auction</span>';
    $('#pauseBtn').classList.toggle('is-paused', state.paused);
    $('#roomStatusBadge').innerHTML = state.paused ? '<i></i> PAUSED' : '<i></i> ROOM OPEN';
    $('#roomStatusBadge').classList.toggle('paused', state.paused);
    $('#eyebrowDot').classList.toggle('paused', state.paused);

    // Role & Room UI chrome
    $('#userDisplayName').textContent = state.myName || 'Auction Host';
    $('#userAvatar').textContent = getInitials(state.myName || 'A').slice(0, 1);
    const roleDesc =
      state.netMode === 'multiplayer'
        ? `${state.isHost ? 'Host' : 'Attendee'} · ${state.myTeam === 'HOST' ? 'Auctioneer' : state.myTeam}`
        : `Solo · ${state.myTeam === 'HOST' ? 'Commissioner' : state.myTeam}`;
    $('#userRoleLabel').textContent = roleDesc;

    if (state.netMode === 'multiplayer' && state.roomCode) {
      $('#roomCodePill').classList.remove('hidden');
      $('#roomCodeText').textContent = state.roomCode;
      const onlineCount = state.participants.filter((p) => p.online).length || 1;
      $('#onlineCountText').textContent = `${onlineCount} online`;
      $('#roomAttendeesSummary').textContent = `Room ${state.roomCode} · ${onlineCount} online`;
      $('#shareBtn').innerHTML = '↗ <span>Share room</span>';
    } else {
      $('#roomCodePill').classList.add('hidden');
      $('#roomAttendeesSummary').textContent =
        state.myTeam === 'HOST' ? 'Solo room · Commissioner' : `Solo vs AI · Playing as ${state.myTeam}`;
      $('#shareBtn').innerHTML = '↗ <span>Host for friends</span>';
    }

    // Host vs Non-Host control availability
    const canHostControl = state.netMode === 'solo' || state.isHost;
    $('#pauseBtn').classList.toggle('hidden', !canHostControl);
    $('#auctionModeBtn').classList.toggle('hidden', !canHostControl);
    $('#resetTopBtn').classList.toggle('hidden', !canHostControl);
    $('#resetAuctionBtn').classList.toggle('hidden', !canHostControl);
    $('#hostControlsGroup').classList.toggle('hidden', !canHostControl);
    $('#prevLotBtn').classList.toggle('hidden', !canHostControl);
    $('#autoBid').disabled = !canHostControl;
    $('#minusBtn').disabled = !canHostControl;
    $('#plusBtn').disabled = !canHostControl;
    $$('#incrementPresets button').forEach((b) => (b.disabled = !canHostControl));

    const showPass =
      state.myTeam && state.myTeam !== 'HOST' && state.myTeam !== 'SPECTATOR';
    $('#passBtn').classList.toggle('hidden', !showPass);
  }

  function getCategories() {
    const sets = [...new Set(state.players.map((p) => p.set))];
    const list = [{ key: 'ALL', label: 'All Queue' }];
    for (const set of sets) {
      list.push({ key: set, label: set });
    }
    list.push({ key: 'UNSOLD', label: 'Unsold Re-Auction' });
    return list;
  }

  function getQueuePlayers(cat = state.activeCategory) {
    if (cat === 'UNSOLD') {
      return state.players.filter((p) => p.status === 'unsold');
    }
    const avail = state.players.filter((p) => p.status === 'available');
    if (cat === 'ALL') return avail;
    return avail.filter((p) => p.set === cat);
  }

  function countCategoryPlayers(cat) {
    return getQueuePlayers(cat).length;
  }

  function nominatePlayer(playerId, switchToRoom = false) {
    if (state.netMode === 'multiplayer') {
      sendRoomAction('nominate', { playerId }).then((ok) => {
        if (ok && switchToRoom) switchView('room');
      });
      return;
    }
    const player = getPlayerById(playerId);
    state.currentPlayerId = player ? player.id : null;
    state.hasBids = false;
    state.leadingTeamIdx = -1;
    state.passedTeams = [];
    if (player) {
      state.currentBid = player.basePrice;
      state.increment = defaultIncrementFor(player.basePrice);
      const mult = player.capped ? (player.basePrice >= 2 ? 4.2 : 3.2) : 2.5;
      state.autoMaxValuation = round2(player.basePrice * (1 + Math.random() * mult));
    } else {
      state.currentBid = 0;
    }
    if (switchToRoom) {
      switchView('room');
    }
    resetTimer();
    renderLiveStage();
  }

  function canTeamBid(team, player, bidAmount) {
    if (!team || !player) return { ok: false, reason: 'No active player' };
    const stats = computeTeamStats(team);
    if (stats.squadCount >= state.season.maxSquad) {
      return { ok: false, reason: `Squad full (${stats.squadCount}/${state.season.maxSquad})` };
    }
    if (player.overseas && stats.overseasCount >= state.season.maxOverseas) {
      return { ok: false, reason: `Overseas limit (${stats.overseasCount}/${state.season.maxOverseas})` };
    }
    if (team.purse < bidAmount) {
      return { ok: false, reason: `Insufficient purse (${formatShortPurse(team.purse)})` };
    }
    return { ok: true };
  }

  function getNextBidAmount(player) {
    if (!player) return 0;
    return state.hasBids ? round2(state.currentBid + state.increment) : player.basePrice;
  }

  function placeBid(teamIdx = null, silent = false) {
    if (state.netMode === 'multiplayer') {
      const payload = typeof teamIdx === 'number' ? { teamIdx } : {};
      sendRoomAction('bid', payload);
      return true;
    }

    if (state.paused) {
      if (!silent) toast('Resume the auction to place a bid');
      return false;
    }
    const player = getPlayerById(state.currentPlayerId);
    if (!player || player.status === 'sold') {
      if (!silent) toast('No active player on the block');
      return false;
    }

    const bidPrice = getNextBidAmount(player);

    if (teamIdx === null) {
      if (state.myTeam && state.myTeam !== 'HOST' && state.myTeam !== 'SPECTATOR' && !silent) {
        teamIdx = state.teams.findIndex((t) => t.short === state.myTeam);
      } else {
        const eligible = state.teams
          .map((t, idx) => ({ idx, team: t }))
          .filter(
            ({ idx, team }) =>
              idx !== state.leadingTeamIdx &&
              !(silent && team.short === state.myTeam) &&
              !state.passedTeams.includes(team.short) &&
              canTeamBid(team, player, bidPrice).ok
          );
        if (!eligible.length) {
          if (!silent) toast('No other eligible franchise can meet this bid');
          return false;
        }
        eligible.sort((a, b) => b.team.purse - a.team.purse + (Math.random() - 0.5) * 18);
        teamIdx = eligible[0].idx;
      }
    }

    if (teamIdx < 0) return false;
    if (teamIdx === state.leadingTeamIdx && state.hasBids) {
      if (!silent) toast(`${state.teams[teamIdx].name} already holds the highest bid`);
      return false;
    }

    const team = getTeam(teamIdx);
    const check = canTeamBid(team, player, bidPrice);
    if (!check.ok) {
      if (!silent) toast(`${team.short}: ${check.reason}`);
      return false;
    }

    state.hasBids = true;
    state.currentBid = bidPrice;
    state.leadingTeamIdx = teamIdx;
    state.passedTeams = state.passedTeams.filter((s) => s !== team.short);
    pushActivity({
      type: 'bid',
      teamShort: team.short,
      teamColor: team.accent,
      teamBg: team.bg,
      title: team.name,
      subtitle: `bid on ${player.name}`,
      amount: formatCr(bidPrice, false),
      time: 'Now',
    });

    resetTimer();
    renderLiveStage();
    renderTeamsSidebar();
    renderActivity();
    return true;
  }

  function pushActivity(item) {
    const stamped = state.activity.map((a, idx) => (idx === 0 && a.time === 'Now' ? { ...a, time: 'Just now' } : a));
    state.activity = [item, ...stamped].slice(0, 80);
  }

  function markSold() {
    if (state.netMode === 'multiplayer') {
      sendRoomAction('sell');
      return;
    }
    const player = getPlayerById(state.currentPlayerId);
    if (!player) {
      toast('No player on the block');
      return;
    }
    if (!state.hasBids || state.leadingTeamIdx < 0) {
      toast('Place an opening bid before selling this player');
      return;
    }
    const team = getTeam(state.leadingTeamIdx);
    const check = canTeamBid(team, player, state.currentBid);
    if (!check.ok) {
      toast(`${team.short}: ${check.reason}`);
      return;
    }

    clearInterval(state.timerHandle);
    player.status = 'sold';
    player.soldTo = team.short;
    player.soldPrice = state.currentBid;

    team.purse = round2(team.purse - state.currentBid);
    team.spent = round2(team.spent + state.currentBid);
    team.bought.push({ ...player, soldPrice: state.currentBid });

    pushActivity({
      type: 'sold',
      teamShort: team.short,
      teamColor: team.accent,
      teamBg: team.bg,
      title: `${player.name} → ${team.short}`,
      subtitle: `Sold to ${team.name}`,
      amount: formatCr(state.currentBid, false),
      time: 'Now',
    });

    showSoldModal(player.name, team.name, state.currentBid);

    renderStats();
    renderTeamsSidebar();
    renderActivity();
    renderSquads();
    renderPool();
  }

  function showSoldModal(playerName, teamName, price) {
    $('#soldName').textContent = playerName;
    $('#soldCopy').textContent = `has been picked up by ${teamName}`;
    $('#soldPrice').innerHTML = formatCr(price, true);
    $('#soldModal').classList.add('open');
  }

  function markUnsold() {
    if (state.netMode === 'multiplayer') {
      sendRoomAction('unsold');
      return;
    }
    const player = getPlayerById(state.currentPlayerId);
    if (!player) {
      toast('No player on the block');
      return;
    }
    player.status = 'unsold';
    player.soldTo = null;
    player.soldPrice = null;

    pushActivity({
      type: 'unsold',
      teamShort: '—',
      teamColor: '#fca5a5',
      teamBg: '#3a2228',
      title: player.name,
      subtitle: 'Marked unsold',
      amount: formatCr(player.basePrice, false),
      time: 'Now',
    });

    toast(`${player.name} marked unsold`);
    advanceQueue(1);
    renderStats();
    renderActivity();
    renderPool();
  }

  function advanceQueue(step = 1) {
    if (state.netMode === 'multiplayer') {
      sendRoomAction(step < 0 ? 'prev' : 'next');
      return;
    }
    const queue = getQueuePlayers();
    if (!queue.length) {
      nominatePlayer(null);
      toast('No remaining players in this category');
      return;
    }
    const curIdx = queue.findIndex((p) => p.id === state.currentPlayerId);
    if (curIdx === -1) {
      nominatePlayer(queue[0].id);
      return;
    }
    const nextIdx = (curIdx + step + queue.length) % queue.length;
    nominatePlayer(queue[nextIdx].id);
  }

  function resetTimer() {
    clearInterval(state.timerHandle);
    if (state.netMode === 'multiplayer') {
      updateTimerUI();
      return;
    }
    state.timer = DEFAULT_TIMER;
    updateTimerUI();
    state.timerHandle = setInterval(() => {
      if (state.netMode === 'multiplayer' || state.paused || !state.currentPlayerId) return;
      if ($('.modal-backdrop.open')) return;
      state.timer = Math.max(0, state.timer - 1);
      updateTimerUI();
      if (state.timer === 0) {
        clearInterval(state.timerHandle);
        toast(
          state.hasBids
            ? 'Timer expired — click Sell player or continue bidding'
            : 'Timer expired with no bids — mark unsold or open bidding'
        );
      }
    }, 1000);
  }

  function updateTimerUI() {
    const clockEl = $('#clock');
    const barEl = $('#timerBar');
    if (state.paused) {
      clockEl.innerHTML = `00:${String(state.timer).padStart(2, '0')} <i>paused</i>`;
      clockEl.className = 'timer-warn';
    } else {
      clockEl.innerHTML = `00:${String(state.timer).padStart(2, '0')} <i>remaining</i>`;
      clockEl.className = state.timer <= 3 ? 'timer-crit' : state.timer <= 6 ? 'timer-warn' : '';
    }
    const pct = Math.max(0, Math.min(100, (state.timer / DEFAULT_TIMER) * 100));
    barEl.style.width = `${pct}%`;
    barEl.className = 'timer-bar' + (state.timer <= 3 ? ' crit' : state.timer <= 6 ? ' warn' : '');
  }

  function startAutoBidLoop() {
    clearInterval(state.autoBidHandle);
    state.autoBidHandle = setInterval(() => {
      if (state.netMode === 'multiplayer') return;
      if (!$('#autoBid').checked) return;
      if (state.paused || state.timer <= 2 || $('.modal-backdrop.open')) return;
      const player = getPlayerById(state.currentPlayerId);
      if (!player || player.status === 'sold') return;
      const nextPrice = getNextBidAmount(player);
      if (nextPrice > state.autoMaxValuation) return;
      if (Math.random() < 0.65) {
        placeBid(null, true);
      }
    }, 2200);
  }

  function applyPhoto(imgEl, wrapEl, initialsEl, player) {
    initialsEl.textContent = getInitials(player.name);
    if (!player.photo) {
      imgEl.removeAttribute('src');
      wrapEl.classList.add('is-placeholder');
      return;
    }
    wrapEl.classList.remove('is-placeholder');
    imgEl.alt = `Official portrait of ${player.name}`;
    imgEl.onerror = () => {
      imgEl.onerror = null;
      wrapEl.classList.add('is-placeholder');
    };
    imgEl.src = player.photo;
  }

  function renderAvatarHtml(player) {
    const initials = escapeHtml(getInitials(player.name));
    if (player.photo) {
      return `<img src="${escapeHtml(player.photo)}" alt="${escapeHtml(player.name)}" loading="lazy" onerror="this.remove()">`;
    }
    return `<span>${initials}</span>`;
  }

  function renderCategoryBar() {
    const bar = $('#categoryBar');
    const cats = getCategories();
    const canSwitchCat = state.netMode === 'solo' || state.isHost;
    bar.innerHTML = cats
      .map((c) => {
        const count = countCategoryPlayers(c.key);
        const active = state.activeCategory === c.key ? 'active' : '';
        return `<button type="button" class="cat-pill ${active}" data-cat="${escapeHtml(c.key)}" ${!canSwitchCat ? 'disabled' : ''}>${escapeHtml(c.label)} <span>${count}</span></button>`;
      })
      .join('');
    if (canSwitchCat) {
      $$('#categoryBar .cat-pill').forEach((btn) => {
        btn.addEventListener('click', () => {
          const cat = btn.dataset.cat;
          if (state.netMode === 'multiplayer') {
            sendRoomAction('setCategory', { category: cat });
            return;
          }
          state.activeCategory = cat;
          const q = getQueuePlayers();
          if (q.length && !q.some((p) => p.id === state.currentPlayerId)) {
            nominatePlayer(q[0].id);
          } else {
            renderCategoryBar();
            renderUpNext();
          }
        });
      });
    }
  }

  function renderLiveStage() {
    renderCategoryBar();
    const player = getPlayerById(state.currentPlayerId);
    const wrap = $('#playerPhotoWrap');
    const img = $('#playerPhoto');
    const initials = $('#placeholderInitials');

    if (!player) {
      $('#lotNumber').textContent = '#---';
      $('#cappedBadge').textContent = 'QUEUE COMPLETE';
      $('#categoryChip').textContent = state.activeCategory;
      $('#playerRole').innerHTML = 'AUCTION QUEUE <span>·</span> EMPTY';
      $('#playerName').textContent = 'No players left in this set';
      $('#playerSub').innerHTML = 'Switch category above or open Player Pool to bring an unsold player back.';
      $('#playerAge').textContent = '—';
      $('#playerBatStyle').textContent = '—';
      $('#playerBowlStyle').textContent = '—';
      $('#basePrice').innerHTML = '—';
      $('#currentBid').innerHTML = '—';
      $('#bidStateLabel').textContent = 'QUEUE COMPLETE';
      $('#bidderLabel').textContent = 'Select another category or player from Player pool';
      $('#bidBtn').disabled = true;
      $('#paddleStrip').innerHTML = '';
      wrap.classList.add('is-placeholder');
      initials.textContent = 'IPL';
      img.removeAttribute('src');
      $('#photoTag').innerHTML = 'IPL <span>🏏</span>';
      renderUpNext();
      return;
    }

    $('#lotNumber').textContent = `#${String(player.lotNo).padStart(3, '0')}`;
    $('#cappedBadge').textContent = player.capped ? 'CAPPED' : 'UNCAPPED';
    $('#categoryChip').textContent = player.set.toUpperCase();
    $('#playerRole').innerHTML = `${escapeHtml(player.role.toUpperCase())} <span>·</span> ${player.overseas ? 'OVERSEAS' : 'INDIAN'}`;
    $('#playerName').textContent = player.name;
    $('#playerSub').innerHTML = `${escapeHtml(player.country)} <span>·</span> ${escapeHtml(state.season.title)} Pool`;
    $('#playerAge').textContent = player.age ? `${player.age} yrs` : 'N/A';
    $('#playerBatStyle').textContent = player.battingStyle;
    $('#playerBowlStyle').textContent = player.bowlingStyle;
    $('#basePrice').innerHTML = formatCr(player.basePrice, true);
    $('#photoTag').innerHTML = `${escapeHtml(player.country.toUpperCase())} <span>${player.flag}</span>`;
    applyPhoto(img, wrap, initials, player);

    const nextBid = getNextBidAmount(player);
    $('#currentBid').innerHTML = formatCr(state.currentBid, true);
    $('#bidStateLabel').textContent = state.hasBids ? 'HIGHEST BID' : 'OPENING RESERVE';

    if (state.hasBids && state.leadingTeamIdx >= 0) {
      const leadTeam = getTeam(state.leadingTeamIdx);
      $('#bidderLabel').innerHTML = `
        <span class="lead-pill" style="background:${leadTeam.bg};color:${leadTeam.accent};border:1px solid ${leadTeam.color}55">${leadTeam.short}</span>
        <span><b>${escapeHtml(leadTeam.name)}</b> leads the bidding</span>
      `;
    } else {
      $('#bidderLabel').textContent = 'No bids yet — place opening bid';
    }

    const isTeamOwner = state.myTeam && state.myTeam !== 'HOST' && state.myTeam !== 'SPECTATOR';
    const isSpectator = state.myTeam === 'SPECTATOR';
    if (isSpectator) {
      $('#bidButtonText').textContent = 'Spectating';
      $('#bidBtn').disabled = true;
    } else if (isTeamOwner) {
      const myTeamObj = state.teams.find((t) => t.short === state.myTeam);
      const myIdx = state.teams.findIndex((t) => t.short === state.myTeam);
      const alreadyLeading = myIdx === state.leadingTeamIdx && state.hasBids;
      const canMyTeam = myTeamObj && canTeamBid(myTeamObj, player, nextBid).ok;
      $('#bidButtonText').textContent = alreadyLeading ? `${state.myTeam} Leading` : `Bid for ${state.myTeam}`;
      $('#bidBtn').disabled = alreadyLeading || !canMyTeam || state.paused;
    } else {
      $('#bidButtonText').textContent = state.hasBids ? 'Place bid' : 'Open bid';
      $('#bidBtn').disabled = state.paused;
    }

    $('#bidButtonPrice').textContent = formatCr(nextBid, false);
    $('#incrementLabel').textContent = `${formatCr(state.increment, false)} increment`;

    $$('#incrementPresets button').forEach((b) => {
      b.classList.toggle('active', Math.abs(parseFloat(b.dataset.inc) - state.increment) < 0.001);
    });

    renderPaddles(player, nextBid);
    renderUpNext();
  }

  function renderPaddles(player, nextBid) {
    const strip = $('#paddleStrip');
    const isMulti = state.netMode === 'multiplayer';

    $('#paddleStripTitle').textContent = isMulti
      ? state.isHost
        ? 'FRANCHISE PADDLES — CLICK YOUR TEAM OR UNCLAIMED TEAMS'
        : 'LIVE FRANCHISE STATUS — BID WITH YOUR TEAM PADDLE'
      : 'FRANCHISE PADDLES — CLICK A TEAM TO PLACE BID';

    strip.innerHTML = state.teams
      .map((team, idx) => {
        const isLeading = idx === state.leadingTeamIdx && state.hasBids;
        const isMine = team.short === state.myTeam;
        const claimedBy = state.participants.find(
          (p) => p.online && p.teamShort === team.short && p.id !== state.clientId
        );
        const check = canTeamBid(team, player, nextBid);
        let allowed = !isLeading && check.ok && !state.paused;
        if (isMulti) {
          if (state.myTeam === 'SPECTATOR') allowed = false;
          else if (!state.isHost && !isMine) allowed = false;
          else if (state.isHost && claimedBy) allowed = false;
        }
        const title = claimedBy
          ? `Controlled by ${claimedBy.name}`
          : isLeading
          ? 'Currently leading'
          : check.ok
          ? `Bid ${formatCr(nextBid, false)} for ${team.name}`
          : check.reason;

        return `
          <button type="button"
            class="paddle-btn ${isLeading ? 'is-leading' : ''} ${isMine ? 'is-mine' : ''}"
            style="--team-color:${team.color}"
            data-team-idx="${idx}"
            title="${escapeHtml(title)}"
            ${allowed ? '' : 'disabled'}>
            <span class="paddle-left">
              <span class="paddle-dot" style="background:${team.color}"></span>
              <span class="paddle-code">${team.short}</span>
            </span>
            <span class="paddle-purse">${formatShortPurse(team.purse)}</span>
          </button>
        `;
      })
      .join('');

    $$('#paddleStrip .paddle-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        placeBid(Number(btn.dataset.teamIdx));
      });
    });
  }

  function renderUpNext() {
    const queue = getQueuePlayers();
    const curIdx = queue.findIndex((p) => p.id === state.currentPlayerId);
    const upcoming = [];
    if (queue.length > 1) {
      const start = curIdx >= 0 ? curIdx + 1 : 0;
      for (let i = 0; i < Math.min(3, queue.length - (curIdx >= 0 ? 1 : 0)); i++) {
        upcoming.push(queue[(start + i) % queue.length]);
      }
    }
    const list = $('#upNext');
    if (!upcoming.length) {
      list.innerHTML = `<div class="up-next-item"><div class="up-next-info"><b>Queue end reached</b><small>Switch category or check Player Pool</small></div></div>`;
      return;
    }
    const canJump = state.netMode === 'solo' || state.isHost;
    list.innerHTML = upcoming
      .map(
        (p) => `
      <button type="button" class="up-next-item" data-jump-id="${escapeHtml(p.id)}" ${canJump ? '' : 'disabled'}>
        <div class="up-next-avatar">${renderAvatarHtml(p)}</div>
        <div class="up-next-info">
          <b>${escapeHtml(p.name)}</b>
          <small>${escapeHtml(p.role)} · ${escapeHtml(p.country)} ${p.flag}</small>
        </div>
        <span class="up-next-price">${formatCr(p.basePrice, false)}</span>
      </button>
    `
      )
      .join('');

    if (canJump) {
      $$('#upNext [data-jump-id]').forEach((btn) => {
        btn.addEventListener('click', () => nominatePlayer(btn.dataset.jumpId));
      });
    }
  }

  function renderTeamsSidebar() {
    const container = $('#teamList');
    const sorted = state.teams
      .map((t, idx) => ({ ...computeTeamStats(t), idx }))
      .sort((a, b) => b.purse - a.purse);

    container.innerHTML = sorted
      .map((t) => {
        const leading = t.idx === state.leadingTeamIdx && state.hasBids ? 'leading' : '';
        return `
        <div class="team-row ${leading}" data-open-squad="${t.short}" title="View ${escapeHtml(t.name)} squad">
          <div class="team-logo" style="background:${t.bg};color:${t.accent}">${t.short}</div>
          <div class="team-name">
            <b>${escapeHtml(t.name)}</b>
            <small>${t.squadCount}/${state.season.maxSquad} squad · ${t.overseasCount}/8 OS</small>
          </div>
          <div class="team-purse">
            <b>₹ ${t.purse.toFixed(2)} Cr</b>
            <small>${t.bought.length} bought</small>
          </div>
        </div>
      `;
      })
      .join('');

    $$('#teamList [data-open-squad]').forEach((row) => {
      row.addEventListener('click', () => {
        state.selectedSquadShort = row.dataset.openSquad;
        switchView('squads');
      });
    });
  }

  function renderAttendeesAndChat() {
    const chipsEl = $('#attendeesList');
    if (state.netMode === 'multiplayer' && state.participants.length) {
      chipsEl.innerHTML = state.participants
        .map((p) => {
          const teamMeta = state.teams.find((t) => t.short === p.teamShort);
          const color = teamMeta ? teamMeta.accent : p.isHost ? '#d5fa63' : '#9ca3af';
          const tag = p.teamShort === 'HOST' ? 'HOST' : p.teamShort === 'SPECTATOR' ? 'SPEC' : p.teamShort;
          return `
          <span class="attendee-chip ${p.online ? '' : 'offline'}">
            <i></i>
            <span>${escapeHtml(p.name)}</span>
            <span class="attendee-team-tag" style="color:${color}">${escapeHtml(tag)}</span>
          </span>
        `;
        })
        .join('');
    } else {
      const label = state.myTeam === 'HOST' ? 'Commissioner' : state.myTeam;
      chipsEl.innerHTML = `
        <span class="attendee-chip"><i></i><span>${escapeHtml(state.myName)}</span><span class="attendee-team-tag" style="color:var(--lime)">${escapeHtml(label)}</span></span>
        <span class="attendee-chip"><i></i><span>AI Coaches</span><span class="attendee-team-tag" style="color:#c9b5ff">AUTO</span></span>
      `;
    }

    const feedEl = $('#chatFeed');
    feedEl.innerHTML = state.chat
      .slice(-30)
      .map(
        (m) => `
      <div class="chat-msg">
        <span class="chat-tag">${escapeHtml(m.teamShort || 'IPL')}</span>
        <b>${escapeHtml(m.sender)}:</b>
        <span>${escapeHtml(m.text)}</span>
      </div>
    `
      )
      .join('');
    feedEl.scrollTop = feedEl.scrollHeight;
  }

  function renderStats() {
    const total = state.players.length;
    const soldPlayers = state.players.filter((p) => p.status === 'sold');
    const unsoldPlayers = state.players.filter((p) => p.status === 'unsold');
    const availPlayers = state.players.filter((p) => p.status === 'available');
    const auctionSpend = state.teams.reduce((sum, t) => sum + t.spent, 0);
    const processed = soldPlayers.length + unsoldPlayers.length;
    const pct = total ? Math.round((processed / total) * 100) : 0;

    $('#soldCount').innerHTML = `${String(soldPlayers.length).padStart(2, '0')} <i>/ ${total}</i>`;
    $('#spentTotal').innerHTML = `₹ ${auctionSpend.toFixed(1)} <i>Cr</i>`;
    $('#remainingCount').innerHTML = `${availPlayers.length} <i>queued · ${unsoldPlayers.length} unsold</i>`;
    $('#progressText').textContent = `${pct}%`;
    $('#progressBar').style.width = `${pct}%`;
  }

  function renderActivityRows(items) {
    return items
      .map(
        (a) => `
      <div class="activity-row">
        <div class="activity-team" style="background:${a.teamBg};color:${a.teamColor}">${escapeHtml(a.teamShort)}</div>
        <div>
          <b>${escapeHtml(a.title)}</b>
          <small>${escapeHtml(a.subtitle)}</small>
        </div>
        <strong>${escapeHtml(a.amount)}</strong>
        <time>${escapeHtml(a.time)}</time>
      </div>
    `
      )
      .join('');
  }

  function renderActivity() {
    $('#activityList').innerHTML = renderActivityRows(state.activity.slice(0, 5));
    $('#activityModalList').innerHTML = renderActivityRows(state.activity);
  }

  function renderSquads() {
    const cardsEl = $('#squadTeamCards');
    const detailEl = $('#squadDetailPanel');

    cardsEl.innerHTML = state.teams
      .map((raw) => {
        const t = computeTeamStats(raw);
        const active = t.short === state.selectedSquadShort ? 'active' : '';
        return `
        <button type="button" class="squad-team-card ${active}" data-squad-short="${t.short}">
          <div class="squad-card-top">
            <div class="team-logo" style="background:${t.bg};color:${t.accent}">${t.short}</div>
            <div>
              <b>${escapeHtml(t.name)}</b>
              <small>${t.squadCount}/${state.season.maxSquad} players · ${t.overseasCount}/8 OS</small>
            </div>
          </div>
          <div class="squad-card-stats">
            <span>Purse left</span>
            <strong>₹ ${t.purse.toFixed(2)} Cr</strong>
          </div>
        </button>
      `;
      })
      .join('');

    $$('#squadTeamCards [data-squad-short]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedSquadShort = btn.dataset.squadShort;
        renderSquads();
      });
    });

    const rawTeam = state.teams.find((t) => t.short === state.selectedSquadShort) || state.teams[0];
    if (!rawTeam) return;
    const team = computeTeamStats(rawTeam);
    const batters = team.squad.filter((p) => p.role === 'Batter').length;
    const wks = team.squad.filter((p) => p.role === 'Wicketkeeper').length;
    const ars = team.squad.filter((p) => p.role === 'All-Rounder').length;
    const bowlers = team.squad.filter((p) => p.role === 'Bowler').length;

    const rosterCombined = [
      ...team.bought.map((p) => ({ ...p, _tag: 'bought', _price: p.soldPrice })),
      ...team.retained.map((p) => ({ ...p, _tag: p.squadStatus || 'retained', _price: p.retainedPrice })),
    ];

    detailEl.innerHTML = `
      <div class="squad-detail-head">
        <div class="squad-detail-brand">
          <div class="squad-detail-logo" style="background:${team.bg};color:${team.accent};border:1px solid ${team.color}55">${team.short}</div>
          <div>
            <h2>${escapeHtml(team.name)}</h2>
            <p>${state.season.title} · ${team.retained.length} retained/pre-auction · ${team.bought.length} bought live · BAT ${batters} · WK ${wks} · AR ${ars} · BOWL ${bowlers}</p>
          </div>
        </div>
        <div class="squad-metrics-row">
          <div class="squad-metric-pill">
            <small>AVAILABLE PURSE</small>
            <b style="color:var(--lime)">₹ ${team.purse.toFixed(2)} Cr</b>
          </div>
          <div class="squad-metric-pill">
            <small>AUCTION SPENT</small>
            <b>₹ ${team.spent.toFixed(2)} Cr</b>
          </div>
          <div class="squad-metric-pill">
            <small>SQUAD SIZE</small>
            <b>${team.squadCount} / ${state.season.maxSquad}</b>
          </div>
          <div class="squad-metric-pill">
            <small>OVERSEAS</small>
            <b>${team.overseasCount} / ${state.season.maxOverseas}</b>
          </div>
        </div>
      </div>
      <div class="squad-roster-grid">
        ${
          rosterCombined.length
            ? rosterCombined
                .map(
                  (p) => `
            <div class="roster-card">
              <div class="roster-avatar">${renderAvatarHtml(p)}</div>
              <div class="roster-info">
                <b>${escapeHtml(p.name)}</b>
                <small>${escapeHtml(p.role)} · ${escapeHtml(p.country)} ${p.flag}</small>
                <small>${escapeHtml(p.battingStyle)} · ${escapeHtml(p.bowlingStyle)}</small>
                <div class="roster-meta">
                  <span class="roster-tag ${p._tag === 'bought' ? 'bought' : 'retained'}">${p._tag === 'bought' ? 'AUCTION BUY' : escapeHtml(p._tag)}</span>
                  <span class="roster-price">${p._price ? formatCr(p._price, false) : 'Retained'}</span>
                </div>
              </div>
            </div>
          `
                )
                .join('')
            : '<p style="color:var(--muted)">No players in squad yet.</p>'
        }
      </div>
    `;
  }

  function populateDynamicFilterOptions() {
    const sets = [...new Set(state.players.map((p) => p.set))];
    const countries = [...new Set(state.players.map((p) => p.country).filter((c) => c !== 'India'))].sort();

    $('#filterSet').innerHTML =
      '<option value="all">All sets</option>' +
      sets.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('');

    $('#filterCountry').innerHTML =
      '<option value="all">All countries</option>' +
      '<option value="India">India (Domestic)</option>' +
      '<option value="OVERSEAS">All Overseas</option>' +
      countries.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');

    $('#filterTeam').innerHTML =
      '<option value="all">All / Any team</option>' +
      '<option value="unassigned">Not yet bought</option>' +
      state.teams.map((t) => `<option value="${t.short}">${t.short} — ${escapeHtml(t.name)}</option>`).join('');
  }

  function resetFilters(render = true) {
    state.filters = { search: '', status: 'all', role: 'all', set: 'all', country: 'all', base: 'all', team: 'all' };
    $('#poolSearch').value = '';
    $('#filterStatus').value = 'all';
    $('#filterRole').value = 'all';
    $('#filterSet').value = 'all';
    $('#filterCountry').value = 'all';
    $('#filterBase').value = 'all';
    $('#filterTeam').value = 'all';
    state.poolPage = 1;
    if (render) renderPool();
  }

  function getFilteredPlayers() {
    const f = state.filters;
    const q = f.search.trim().toLowerCase();
    return state.players.filter((p) => {
      if (q) {
        const hay = `${p.name} ${p.country} ${p.role} ${p.battingStyle} ${p.bowlingStyle} ${p.set}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (f.status !== 'all' && p.status !== f.status) return false;
      if (f.role !== 'all' && p.role !== f.role) return false;
      if (f.set !== 'all' && p.set !== f.set) return false;
      if (f.country === 'India' && p.overseas) return false;
      else if (f.country === 'OVERSEAS' && !p.overseas) return false;
      else if (f.country !== 'all' && f.country !== 'India' && f.country !== 'OVERSEAS' && p.country !== f.country) return false;

      if (f.base === '2' && p.basePrice !== 2) return false;
      if (f.base === '1-1.5' && (p.basePrice < 1 || p.basePrice > 1.5)) return false;
      if (f.base === '0.4-0.75' && (p.basePrice < 0.4 || p.basePrice > 0.75)) return false;
      if (f.base === '0.3' && p.basePrice !== 0.3) return false;

      if (f.team === 'unassigned' && p.soldTo) return false;
      if (f.team !== 'all' && f.team !== 'unassigned' && p.soldTo !== f.team) return false;
      return true;
    });
  }

  function renderPool() {
    const list = getFilteredPlayers();
    const totalPages = Math.max(1, Math.ceil(list.length / POOL_PAGE_SIZE));
    if (state.poolPage > totalPages) state.poolPage = totalPages;
    const start = (state.poolPage - 1) * POOL_PAGE_SIZE;
    const slice = list.slice(start, start + POOL_PAGE_SIZE);

    $('#poolResultCount').textContent = `Showing ${slice.length} of ${list.length} matching players (${state.players.length} total)`;

    const grid = $('#poolGrid');
    if (!slice.length) {
      grid.innerHTML = `<div class="panel" style="grid-column:1/-1;text-align:center;padding:34px"><p style="margin:0;color:var(--muted)">No players match the current search and filters.</p></div>`;
      $('#poolPagination').innerHTML = '';
      return;
    }

    const canNominateHost = state.netMode === 'solo' || state.isHost;

    grid.innerHTML = slice
      .map((p) => {
        const statusHtml =
          p.status === 'sold'
            ? `<span class="pool-status-pill sold">SOLD · ${escapeHtml(p.soldTo)} (${formatCr(p.soldPrice, false)})</span>`
            : p.status === 'unsold'
            ? `<span class="pool-status-pill unsold">UNSOLD · Base ${formatCr(p.basePrice, false)}</span>`
            : `<span class="pool-status-pill available">BASE ${formatCr(p.basePrice, false)}</span>`;

        const canNominate = p.status !== 'sold' && canNominateHost;
        return `
        <article class="pool-card">
          <div class="pool-card-top">
            <div class="pool-avatar">${renderAvatarHtml(p)}</div>
            <div class="pool-card-title">
              <b>${escapeHtml(p.name)}</b>
              <small>${escapeHtml(p.country)} ${p.flag} · ${p.age ? `${p.age} yrs` : 'Age N/A'}</small>
              <div class="pool-badges">
                <span class="badge-mini">${escapeHtml(p.role)}</span>
                <span class="badge-mini">${p.capped ? 'Capped' : 'Uncapped'}</span>
                <span class="badge-mini set">${escapeHtml(p.set)}</span>
              </div>
            </div>
          </div>
          <div class="pool-styles">
            <div><small>BATTING</small><span>${escapeHtml(p.battingStyle)}</span></div>
            <div><small>BOWLING</small><span>${escapeHtml(p.bowlingStyle)}</span></div>
          </div>
          <div class="pool-card-foot">
            ${statusHtml}
            ${
              canNominate
                ? `<button type="button" class="nominate-btn" data-nominate-id="${escapeHtml(p.id)}">Bring to block →</button>`
                : ''
            }
          </div>
        </article>
      `;
      })
      .join('');

    $$('#poolGrid [data-nominate-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.nominateId;
        const pl = getPlayerById(id);
        if (state.netMode === 'solo') {
          state.activeCategory = pl && pl.status === 'unsold' ? 'UNSOLD' : 'ALL';
        }
        nominatePlayer(id, true);
        toast(`${pl ? pl.name : 'Player'} brought to the auction block`);
      });
    });

    const pag = $('#poolPagination');
    if (totalPages <= 1) {
      pag.innerHTML = '';
    } else {
      pag.innerHTML = `
        <button type="button" class="quiet-button" id="poolPrevPage" ${state.poolPage <= 1 ? 'disabled' : ''}>← Prev</button>
        <span style="color:var(--muted);font-size:11px">Page ${state.poolPage} of ${totalPages}</span>
        <button type="button" class="quiet-button" id="poolNextPage" ${state.poolPage >= totalPages ? 'disabled' : ''}>Next →</button>
      `;
      $('#poolPrevPage')?.addEventListener('click', () => {
        if (state.poolPage > 1) {
          state.poolPage--;
          renderPool();
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
      });
      $('#poolNextPage')?.addEventListener('click', () => {
        if (state.poolPage < totalPages) {
          state.poolPage++;
          renderPool();
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
      });
    }
  }

  function renderRules() {
    const s = state.season;
    const isMega = s.format === 'mega';
    const canSwitch = state.netMode === 'solo' || state.isHost;
    $('#rulesContent').innerHTML = `
      <section class="rule-card rule-highlight">
        <h3>Active Format: ${escapeHtml(s.title)}</h3>
        <p>${
          isMega
            ? 'A full-cycle Mega Auction where franchises retained up to 6 core players and entered with large remaining purses to rebuild 18–25 player squads.'
            : 'A targeted Mini Auction where all 10 franchises retained most of their core roster and compete for remaining open domestic and overseas slots.'
        }</p>
        <ul>
          <li><strong>Venue &amp; Season:</strong> ${escapeHtml(s.venue)} · IPL ${s.year}</li>
          <li><strong>Total Franchise Salary Cap:</strong> ₹${s.purseCap} Cr per team</li>
          <li><strong>Squad Size Limits:</strong> Minimum ${s.minSquad} players, Maximum ${s.maxSquad} players</li>
          <li><strong>Overseas Cap:</strong> Maximum ${s.maxOverseas} overseas players per squad</li>
          <li><strong>Right to Match (RTM):</strong> ${s.rtmEnabled ? 'Available in Mega Auction (6 minus retained players)' : 'Not available in Mini Auction'}</li>
        </ul>
      </section>
      <section class="rule-card">
        <h3>Multiplayer &amp; Open Access</h3>
        <p>Anyone can attend a live auction room from desktop or mobile using the 6-character room code or invite link.</p>
        <ul>
          <li><strong>Claim a Franchise:</strong> Pick any available IPL team to bid with your own paddle and manage your purse.</li>
          <li><strong>AI Coaches:</strong> Unclaimed teams can be filled by smart AI coaches so every auction stays competitive.</li>
          <li><strong>Spectator Mode:</strong> Join as a spectator to follow live bidding, chat, and squad builds.</li>
        </ul>
      </section>
      <section class="rule-card">
        <h3>Bidding &amp; Increment Structure</h3>
        <ul>
          <li><strong>Opening Price:</strong> Players open at their official reserve price (₹30L – ₹2.00 Cr).</li>
          <li><strong>Timer:</strong> Each bid resets the 18-second countdown gavel. In multiplayer rooms, the hammer falls automatically at 0s.</li>
          <li><strong>Unsold Re-Auction:</strong> Unsold players can be brought back anytime via <em>Unsold Re-Auction</em> or the Player Pool.</li>
        </ul>
      </section>
      <section class="rule-card">
        <h3>Switch Auction Format</h3>
        <p>${canSwitch ? 'Switch cleanly between IPL 2025 Mega Auction (287 players) and IPL 2026 Mini Auction (149 players).' : 'Only the room host can switch the auction format during a multiplayer session.'}</p>
        <div style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="outline-button" id="rulesSwitchMega" ${canSwitch ? '' : 'disabled'}>Load IPL 2025 Mega Auction</button>
          <button type="button" class="outline-button" id="rulesSwitchMini" ${canSwitch ? '' : 'disabled'}>Load IPL 2026 Mini Auction</button>
        </div>
      </section>
    `;
    $('#rulesSwitchMega')?.addEventListener('click', () => {
      if (state.netMode === 'multiplayer') sendRoomAction('switchFormat', { mode: 'mega' });
      else loadSeason('mega');
      toast('Switched to IPL 2025 Mega Auction');
    });
    $('#rulesSwitchMini')?.addEventListener('click', () => {
      if (state.netMode === 'multiplayer') sendRoomAction('switchFormat', { mode: 'mini' });
      else loadSeason('mini');
      toast('Switched to IPL 2026 Mini Auction');
    });
  }

  function renderAll() {
    renderStats();
    renderLiveStage();
    renderTeamsSidebar();
    renderAttendeesAndChat();
    renderActivity();
    renderSquads();
    renderPool();
    renderRules();
  }

  // =========================================================================
  // MULTIPLAYER API & SSE CLIENT
  // =========================================================================
  async function apiJson(path, options = {}) {
    const res = await fetch(path, {
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  async function checkServerStatus() {
    const pill = $('#serverStatusPill');
    if (location.protocol === 'file:') {
      state.serverAvailable = false;
      pill.textContent = 'Local file mode (Solo AI)';
      pill.className = 'server-pill offline';
      return false;
    }
    try {
      await apiJson('/api/health');
      state.serverAvailable = true;
      pill.textContent = 'Live Server Connected';
      pill.className = 'server-pill online';
      refreshPublicRooms();
      return true;
    } catch {
      state.serverAvailable = false;
      pill.textContent = 'Offline / Solo Mode';
      pill.className = 'server-pill offline';
      return false;
    }
  }

  function connectStream(code, clientId) {
    if (state.eventSource) {
      state.eventSource.close();
      state.eventSource = null;
    }
    clearInterval(state.timerHandle);
    const es = new EventSource(`/api/rooms/${encodeURIComponent(code)}/stream?clientId=${encodeURIComponent(clientId)}`);
    state.eventSource = es;

    es.addEventListener('state', (ev) => {
      try {
        applyRemoteState(JSON.parse(ev.data));
      } catch { /* ignore */ }
    });

    es.addEventListener('tick', (ev) => {
      try {
        const d = JSON.parse(ev.data);
        state.timer = d.timer;
        updateTimerUI();
      } catch { /* ignore */ }
    });

    es.addEventListener('hammer', (ev) => {
      try {
        const d = JSON.parse(ev.data);
        if (d.outcome === 'sold') {
          showSoldModal(d.playerName, d.teamName, d.price);
        }
      } catch { /* ignore */ }
    });

    es.onerror = () => {
      // Browser EventSource retries automatically
    };
  }

  async function sendRoomAction(type, payload = {}) {
    if (state.netMode !== 'multiplayer' || !state.roomCode || !state.clientId) return false;
    try {
      await apiJson(`/api/rooms/${encodeURIComponent(state.roomCode)}/action`, {
        method: 'POST',
        body: JSON.stringify({ clientId: state.clientId, type, payload }),
      });
      return true;
    } catch (err) {
      toast(err.message);
      return false;
    }
  }

  function disconnectMultiplayer() {
    if (state.eventSource) {
      state.eventSource.close();
      state.eventSource = null;
    }
    state.netMode = 'solo';
    state.roomCode = null;
    state.clientId = null;
    state.isHost = true;
    state.participants = [];
  }

  let selectedHostMode = 'mega';

  async function handleCreateRoom() {
    if (!state.serverAvailable) {
      toast('Start the server (node server.js) to host live multi-device rooms — launching Solo mode instead');
      return;
    }
    const hostName = $('#hostNameInput').value.trim() || 'Auction Host';
    const teamShort = $('#hostTeamSelect').value;
    const aiFill = $('#hostAiFill').checked;
    const isPublic = $('#hostPublic').checked;

    try {
      const data = await apiJson('/api/rooms', {
        method: 'POST',
        body: JSON.stringify({ hostName, mode: selectedHostMode, teamShort, aiFill, isPublic }),
      });
      state.clientId = data.clientId;
      state.isHost = true;
      state.myName = hostName;
      state.myTeam = data.myTeam;
      applyRemoteState(data.state);
      connectStream(data.code, data.clientId);
      history.replaceState(null, '', `?room=${data.code}`);
      closeModals();
      copyRoomLink(data.code, `Room ${data.code} created & invite link copied!`);
    } catch (err) {
      toast(err.message);
    }
  }

  let lookedUpRoom = null;

  async function lookupRoom(codeInput) {
    const code = String(codeInput || '').trim().toUpperCase();
    if (!code) {
      toast('Enter a 6-character room code');
      return;
    }
    if (!state.serverAvailable) {
      toast('Server not connected — run node server.js');
      return;
    }
    try {
      const summary = await apiJson(`/api/rooms/${encodeURIComponent(code)}`);
      lookedUpRoom = summary;
      $('#joinCodeInput').value = summary.code;
      $('#joinPreview').classList.remove('hidden');
      $('#joinPreviewTitle').textContent = `${summary.seasonTitle} (${summary.code})`;
      $('#joinPreviewMeta').textContent = `${summary.onlineCount} online · ${summary.soldCount}/${summary.totalPlayers} sold`;

      const takenSet = new Set(
        summary.takenTeams.filter((t) => t.online).map((t) => t.teamShort)
      );
      const sel = $('#joinTeamSelect');
      sel.innerHTML =
        `<option value="SPECTATOR">Join as Spectator (Watch &amp; Chat)</option>` +
        summary.teams
          .map((t) => {
            const taken = takenSet.has(t.short);
            return `<option value="${t.short}" ${taken ? 'disabled' : ''}>${t.short} — ${escapeHtml(t.name)} (₹${t.purse.toFixed(2)} Cr)${taken ? ' [TAKEN]' : ''}</option>`;
          })
          .join('');
      const firstOpen = summary.teams.find((t) => !takenSet.has(t.short));
      if (firstOpen) sel.value = firstOpen.short;
    } catch (err) {
      $('#joinPreview').classList.add('hidden');
      toast(err.message);
    }
  }

  async function handleJoinRoom() {
    if (!lookedUpRoom) return;
    const name = $('#joinNameInput').value.trim() || 'Guest Owner';
    const teamShort = $('#joinTeamSelect').value;
    try {
      const data = await apiJson(`/api/rooms/${encodeURIComponent(lookedUpRoom.code)}/join`, {
        method: 'POST',
        body: JSON.stringify({ name, teamShort, clientId: state.roomCode === lookedUpRoom.code ? state.clientId : null }),
      });
      state.clientId = data.clientId;
      state.isHost = data.isHost;
      state.myName = name;
      state.myTeam = data.myTeam;
      applyRemoteState(data.state);
      connectStream(data.code, data.clientId);
      history.replaceState(null, '', `?room=${data.code}`);
      closeModals();
      toast(`Joined room ${data.code} as ${data.myTeam}`);
    } catch (err) {
      toast(err.message);
    }
  }

  async function refreshPublicRooms() {
    const listEl = $('#publicRoomsList');
    if (!state.serverAvailable) {
      listEl.innerHTML = `<p style="color:var(--muted);font-size:11px;margin:4px 0">Start <code>node server.js</code> to host or browse live multiplayer rooms.</p>`;
      return;
    }
    try {
      const { rooms } = await apiJson('/api/rooms');
      if (!rooms.length) {
        listEl.innerHTML = `<p style="color:var(--muted);font-size:11px;margin:4px 0">No open public rooms yet — create one in the Host tab!</p>`;
        return;
      }
      listEl.innerHTML = rooms
        .map(
          (r) => `
        <div class="public-room-row">
          <div>
            <b>${escapeHtml(r.code)}</b> · <span>${escapeHtml(r.seasonTitle)}</span>
            <small>${r.onlineCount} online · ${r.takenTeams.length}/10 franchises claimed · ${r.soldCount} sold</small>
          </div>
          <button type="button" class="nominate-btn" data-pick-room="${escapeHtml(r.code)}">Join →</button>
        </div>
      `
        )
        .join('');
      $$('#publicRoomsList [data-pick-room]').forEach((btn) => {
        btn.addEventListener('click', () => lookupRoom(btn.dataset.pickRoom));
      });
    } catch {
      listEl.innerHTML = '';
    }
  }

  async function copyRoomLink(code, customMsg = null) {
    const url = code ? `${location.origin}/?room=${code}` : location.href;
    try {
      await navigator.clipboard.writeText(url);
      toast(customMsg || `Invite link copied: ${url}`);
    } catch {
      toast(code ? `Share room code ${code}` : 'Share this auction room URL');
    }
  }

  function switchLobbyTab(tabName) {
    $$('.lobby-tab').forEach((b) => b.classList.toggle('active', b.dataset.lobbyTab === tabName));
    $$('.lobby-panel').forEach((p) => p.classList.toggle('active', p.id === `lobby-panel-${tabName}`));
    if (tabName === 'join' && state.serverAvailable) refreshPublicRooms();
  }

  function openLobby(defaultTab = 'host') {
    switchLobbyTab(defaultTab);
    if (state.serverAvailable) refreshPublicRooms();
    $('#lobbyModal').classList.add('open');
  }

  function switchView(view) {
    state.activeView = view;
    $$('.nav-item[data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
    $$('.view-section').forEach((sec) => sec.classList.toggle('active', sec.id === `view-${view}`));
    const titles = {
      room: ['The auction room', 'Build your dream squad. Every bid changes the game.'],
      squads: ['Team squads & purses', 'Inspect live franchise budgets, retained cores, and auction buys.'],
      players: ['Complete player pool', 'Search and filter every registered player, or nominate directly to the block.'],
      rules: ['Auction rules & format', 'Salary caps, squad limits, overseas caps, and bidding guidelines.'],
    };
    const [t, sub] = titles[view] || titles.room;
    $('#pageTitle').innerHTML = `${t}<span class="title-period">.</span>`;
    $('#pageSubtitle').textContent = sub;

    if (view === 'squads') renderSquads();
    if (view === 'players') renderPool();
    if (view === 'rules') renderRules();
    closeMobileSidebar();
  }

  function openMobileSidebar() {
    $('#sidebar').classList.add('open');
    $('#sidebarBackdrop').classList.add('open');
  }

  function closeMobileSidebar() {
    $('#sidebar').classList.remove('open');
    $('#sidebarBackdrop').classList.remove('open');
  }

  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove('show'), 2600);
  }

  function closeModals() {
    $$('.modal-backdrop').forEach((m) => m.classList.remove('open'));
  }

  function bindEvents() {
    $$('[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });
    $$('[data-view-link]').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.viewLink));
    });
    $('[data-view-trigger="room"]')?.addEventListener('click', (e) => {
      e.preventDefault();
      switchView('room');
    });

    $('#menuBtn').addEventListener('click', openMobileSidebar);
    $('#sidebarBackdrop').addEventListener('click', closeMobileSidebar);

    // Live bidding controls
    $('#bidBtn').addEventListener('click', () => placeBid(null, false));
    $('#passBtn').addEventListener('click', () => {
      if (state.netMode === 'multiplayer') {
        sendRoomAction('pass');
        toast(`Passed on current lot (${state.myTeam})`);
      } else if (state.myTeam && state.myTeam !== 'HOST' && state.myTeam !== 'SPECTATOR') {
        if (!state.passedTeams.includes(state.myTeam)) state.passedTeams.push(state.myTeam);
        toast(`Passed on current lot (${state.myTeam})`);
      }
    });

    $('#plusBtn').addEventListener('click', () => {
      const nextInc = state.increment >= 1 ? Math.min(2, round2(state.increment + 0.5)) : round2(state.increment + 0.05);
      if (state.netMode === 'multiplayer') sendRoomAction('setIncrement', { increment: nextInc });
      else {
        state.increment = nextInc;
        renderLiveStage();
      }
    });
    $('#minusBtn').addEventListener('click', () => {
      const nextInc = Math.max(0.05, round2(state.increment - (state.increment > 0.5 ? 0.25 : 0.05)));
      if (state.netMode === 'multiplayer') sendRoomAction('setIncrement', { increment: nextInc });
      else {
        state.increment = nextInc;
        renderLiveStage();
      }
    });
    $$('#incrementPresets button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextInc = parseFloat(btn.dataset.inc);
        if (state.netMode === 'multiplayer') sendRoomAction('setIncrement', { increment: nextInc });
        else {
          state.increment = nextInc;
          renderLiveStage();
        }
      });
    });

    $('#sellBtn').addEventListener('click', markSold);
    $('#unsoldBtn').addEventListener('click', markUnsold);
    $('#nextBtn').addEventListener('click', () => advanceQueue(1));
    $('#prevLotBtn').addEventListener('click', () => advanceQueue(-1));

    $('#pauseBtn').addEventListener('click', () => {
      if (state.netMode === 'multiplayer') {
        sendRoomAction('pause');
      } else {
        state.paused = !state.paused;
        updateSeasonChrome();
        updateTimerUI();
        toast(state.paused ? 'Auction paused' : 'Auction resumed');
      }
    });

    $('#autoBid').addEventListener('change', (e) => {
      if (state.netMode === 'multiplayer') {
        sendRoomAction('toggleAi', { aiFill: e.target.checked });
      } else {
        toast(e.target.checked ? 'AI rival bidding enabled' : 'AI rival bidding turned off');
      }
    });

    $('#soldNext').addEventListener('click', () => {
      closeModals();
      if (state.netMode === 'solo' || state.isHost) advanceQueue(1);
    });

    // Lobby wiring
    $$('.lobby-tab').forEach((b) => b.addEventListener('click', () => switchLobbyTab(b.dataset.lobbyTab)));
    $$('[data-host-mode]').forEach((b) => {
      b.addEventListener('click', () => {
        $$('[data-host-mode]').forEach((x) => x.classList.remove('selected'));
        b.classList.add('selected');
        selectedHostMode = b.dataset.hostMode;
      });
    });

    $('#createRoomBtn').addEventListener('click', handleCreateRoom);
    $('#lookupRoomBtn').addEventListener('click', () => lookupRoom($('#joinCodeInput').value));
    $('#enterRoomBtn').addEventListener('click', handleJoinRoom);
    $('#refreshRoomsBtn').addEventListener('click', refreshPublicRooms);
    $('#startSoloBtn').addEventListener('click', () => {
      disconnectMultiplayer();
      const m = $('#soloModeSelect').value;
      const t = $('#soloTeamSelect').value;
      state.myTeam = t;
      state.myName = t === 'HOST' ? 'Auction Host' : `${t} Owner`;
      $('#autoBid').checked = $('#soloAiCheck').checked;
      history.replaceState(null, '', location.pathname);
      loadSeason(m);
      closeModals();
      toast(`Solo ${m === 'mega' ? 'IPL 2025 Mega' : 'IPL 2026 Mini'} auction started`);
    });

    $('#openLobbyNavBtn').addEventListener('click', () => {
      closeMobileSidebar();
      openLobby('host');
    });
    $('#lobbyTopBtn').addEventListener('click', () => openLobby('join'));
    $('#switchTeamBtn').addEventListener('click', () => {
      if (state.netMode === 'multiplayer' && state.roomCode) {
        openLobby('join');
        lookupRoom(state.roomCode);
      } else {
        openLobby('solo');
      }
    });

    // Chat & quick reactions
    const sendChatText = (txt) => {
      const clean = String(txt || '').trim();
      if (!clean) return;
      if (state.netMode === 'multiplayer') {
        sendRoomAction('chat', { text: clean });
      } else {
        state.chat.push({
          id: String(Date.now()),
          sender: state.myName,
          teamShort: state.myTeam === 'HOST' ? 'HOST' : state.myTeam,
          text: clean,
        });
        renderAttendeesAndChat();
      }
    };
    $('#chatForm').addEventListener('submit', (e) => {
      e.preventDefault();
      sendChatText($('#chatInput').value);
      $('#chatInput').value = '';
    });
    $$('#quickReactions button').forEach((b) => {
      b.addEventListener('click', () => sendChatText(b.dataset.react));
    });

    // Format switch modal
    let pendingMode = state.mode;
    $$('#modeModal .mode-option').forEach((opt) => {
      opt.addEventListener('click', () => {
        $$('#modeModal .mode-option').forEach((x) => x.classList.remove('selected'));
        opt.classList.add('selected');
        pendingMode = opt.dataset.mode;
        $('#startMode').innerHTML =
          pendingMode === 'mega'
            ? 'Start IPL 2025 Mega Auction <span>→</span>'
            : 'Start IPL 2026 Mini Auction <span>→</span>';
      });
    });

    const openModeModal = () => {
      pendingMode = state.mode;
      $$('#modeModal .mode-option').forEach((x) => x.classList.toggle('selected', x.dataset.mode === state.mode));
      $('#startMode').innerHTML =
        state.mode === 'mega'
          ? 'Start IPL 2025 Mega Auction <span>→</span>'
          : 'Start IPL 2026 Mini Auction <span>→</span>';
      $('#modeModal').classList.add('open');
    };

    $('#auctionModeBtn').addEventListener('click', openModeModal);
    $('#sidebarSeasonBtn').addEventListener('click', openModeModal);

    $('#startMode').addEventListener('click', () => {
      closeModals();
      if (state.netMode === 'multiplayer') {
        sendRoomAction('switchFormat', { mode: pendingMode });
      } else {
        loadSeason(pendingMode);
      }
      toast(`${pendingMode === 'mega' ? 'IPL 2025 Mega' : 'IPL 2026 Mini'} auction loaded`);
    });

    $('#activityMore').addEventListener('click', () => {
      renderActivity();
      $('#activityModal').classList.add('open');
    });

    $$('[data-close]').forEach((b) => b.addEventListener('click', closeModals));
    $$('.modal-backdrop').forEach((m) =>
      m.addEventListener('click', (e) => {
        if (e.target === m) closeModals();
      })
    );

    const handleReset = () => {
      if (state.netMode === 'multiplayer') sendRoomAction('reset');
      else loadSeason(state.mode);
      toast('Auction room reset to initial purses and queue');
    };
    $('#resetAuctionBtn').addEventListener('click', handleReset);
    $('#resetTopBtn').addEventListener('click', handleReset);

    $('#shareBtn').addEventListener('click', () => {
      if (state.netMode === 'multiplayer' && state.roomCode) {
        copyRoomLink(state.roomCode);
      } else {
        openLobby('host');
      }
    });
    $('#roomCodePill').addEventListener('click', () => {
      if (state.roomCode) copyRoomLink(state.roomCode);
    });

    // Player pool search & filters
    $('#poolSearch').addEventListener('input', (e) => {
      state.filters.search = e.target.value;
      state.poolPage = 1;
      renderPool();
    });
    const filterMap = [
      ['#filterStatus', 'status'],
      ['#filterRole', 'role'],
      ['#filterSet', 'set'],
      ['#filterCountry', 'country'],
      ['#filterBase', 'base'],
      ['#filterTeam', 'team'],
    ];
    for (const [sel, key] of filterMap) {
      $(sel).addEventListener('change', (e) => {
        state.filters[key] = e.target.value;
        state.poolPage = 1;
        renderPool();
      });
    }
    $('#resetFiltersBtn').addEventListener('click', () => resetFilters(true));
  }

  async function boot() {
    bindEvents();
    loadSeason('mega');
    startAutoBidLoop();
    const online = await checkServerStatus();
    const params = new URLSearchParams(location.search);
    const roomParam = params.get('room');
    if (roomParam && online) {
      switchLobbyTab('join');
      $('#lobbyModal').classList.add('open');
      lookupRoom(roomParam);
    } else if (!online) {
      switchLobbyTab('solo');
      $('#lobbyModal').classList.add('open');
    } else {
      switchLobbyTab('host');
      $('#lobbyModal').classList.add('open');
    }
  }

  boot();
})();
