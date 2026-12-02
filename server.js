'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const os = require('node:os');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const ROOT = __dirname;

// Load shared official IPL datasets from data.js
const dataCode = fs.readFileSync(path.join(ROOT, 'data.js'), 'utf8');
const dataCtx = { window: {} };
vm.runInNewContext(dataCode, dataCtx);
const SEASONS = dataCtx.window.IPL_AUCTION_SEASONS || {};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const round2 = (n) => Math.round(Number(n) * 100) / 100;
const rooms = new Map();

function randomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return rooms.has(code) ? randomCode() : code;
}

function defaultIncrementFor(basePrice) {
  if (basePrice <= 0.5) return 0.05;
  if (basePrice <= 1.25) return 0.1;
  return 0.2;
}

function createRoom({ hostName = 'Auction Host', mode = 'mega', teamShort = 'HOST', aiFill = true, isPublic = true, timerSec = 18 }) {
  const code = randomCode();
  const hostId = crypto.randomUUID();
  const room = {
    code,
    hostId,
    isPublic: Boolean(isPublic),
    aiFill: Boolean(aiFill),
    timerSec: Math.max(8, Math.min(45, Number(timerSec) || 18)),
    createdAt: Date.now(),
    lastActivityAt: Date.now(),
    participants: new Map(), // clientId -> { id, name, teamShort, isHost, online, joinedAt }
    streams: new Map(), // clientId -> res
    chat: [],
    tickHandle: null,
    advanceTimeout: null,
    aiNextBidAt: 0,
  };

  initRoomSeason(room, mode === 'mini' ? 'mini' : 'mega');

  const assignedTeam = teamShort && teamShort !== 'HOST' && teamShort !== 'SPECTATOR'
    ? teamShort
    : 'HOST';

  room.participants.set(hostId, {
    id: hostId,
    name: String(hostName || 'Auction Host').slice(0, 28),
    teamShort: assignedTeam,
    isHost: true,
    online: true,
    joinedAt: Date.now(),
  });

  room.chat.push({
    id: crypto.randomUUID(),
    sender: 'Room System',
    teamShort: 'IPL',
    text: `${hostName} opened room ${code} (${room.season.title}). Share the code or invite link so others can attend!`,
    ts: Date.now(),
  });

  startRoomTick(room);
  rooms.set(code, room);
  return { room, hostId };
}

function initRoomSeason(room, mode) {
  const key = mode === 'mini' ? '2026' : '2025';
  const src = SEASONS[key];
  room.mode = mode;
  room.season = {
    year: src.year,
    format: src.format,
    title: src.title,
    venue: src.venue,
    purseCap: src.purseCap,
    maxSquad: src.maxSquad,
    minSquad: src.minSquad,
    maxOverseas: src.maxOverseas,
    rtmEnabled: src.rtmEnabled,
  };
  room.teams = src.teams.map((t) => ({
    ...t,
    purse: round2(t.initialPurse),
    spent: 0,
    retained: t.retained.map((r) => ({ ...r })),
    bought: [],
  }));
  room.players = src.players.map((p, idx) => ({
    ...p,
    lotNo: idx + 1,
    status: 'available',
    soldTo: null,
    soldPrice: null,
  }));
  room.activeCategory = 'ALL';
  room.paused = false;
  room.passedTeams = new Set();
  room.activity = [
    {
      type: 'system',
      teamShort: 'IPL',
      teamColor: '#d5fa63',
      teamBg: '#252d1d',
      title: `${src.title} room ready`,
      subtitle: `${room.players.length} players · ${src.venue}`,
      amount: `₹${src.purseCap} Cr cap`,
      time: 'Now',
    },
  ];
  const first = getQueuePlayers(room)[0] || room.players[0];
  nominatePlayer(room, first ? first.id : null);
}

function getQueuePlayers(room, cat = room.activeCategory) {
  if (cat === 'UNSOLD') {
    return room.players.filter((p) => p.status === 'unsold');
  }
  const avail = room.players.filter((p) => p.status === 'available');
  if (cat === 'ALL') return avail;
  return avail.filter((p) => p.set === cat);
}

function getPlayer(room, id) {
  return room.players.find((p) => p.id === id) || null;
}

function computeTeamStats(team) {
  const squad = [...team.retained, ...team.bought];
  const overseasCount = squad.filter((p) => p.overseas).length;
  return {
    ...team,
    squadCount: squad.length,
    overseasCount,
  };
}

function canTeamBid(room, team, player, bidAmount) {
  if (!team || !player) return { ok: false, reason: 'No active player' };
  const stats = computeTeamStats(team);
  if (stats.squadCount >= room.season.maxSquad) {
    return { ok: false, reason: `Squad full (${stats.squadCount}/${room.season.maxSquad})` };
  }
  if (player.overseas && stats.overseasCount >= room.season.maxOverseas) {
    return { ok: false, reason: `Overseas limit (${stats.overseasCount}/${room.season.maxOverseas})` };
  }
  if (team.purse < bidAmount) {
    return { ok: false, reason: `Insufficient purse (₹${team.purse.toFixed(2)} Cr)` };
  }
  return { ok: true };
}

function nominatePlayer(room, playerId) {
  clearTimeout(room.advanceTimeout);
  room.advanceTimeout = null;
  const player = getPlayer(room, playerId);
  room.currentPlayerId = player ? player.id : null;
  room.hasBids = false;
  room.leadingTeamIdx = -1;
  room.lotSettled = false;
  room.passedTeams = new Set();
  if (player) {
    room.currentBid = player.basePrice;
    room.increment = defaultIncrementFor(player.basePrice);
    const mult = player.capped ? (player.basePrice >= 2 ? 4.4 : 3.2) : 2.6;
    room.autoMaxValuation = round2(player.basePrice * (1 + Math.random() * mult));
  } else {
    room.currentBid = 0;
  }
  room.timer = room.timerSec;
  room.aiNextBidAt = Date.now() + 2400;
}

function pushActivity(room, item) {
  const stamped = room.activity.map((a, idx) => (idx === 0 && a.time === 'Now' ? { ...a, time: 'Just now' } : a));
  room.activity = [item, ...stamped].slice(0, 80);
}

function formatAmount(val) {
  if (val > 0 && val < 1) return `₹${Math.round(val * 100)} L`;
  return `₹${Number(val).toFixed(2)} Cr`;
}

function getNextBidAmount(room, player) {
  if (!player) return 0;
  return room.hasBids ? round2(room.currentBid + room.increment) : player.basePrice;
}

function placeBid(room, teamIdx, actorName = null) {
  if (room.paused || room.lotSettled) return { ok: false, error: 'Auction is paused or lot settled' };
  const player = getPlayer(room, room.currentPlayerId);
  if (!player || player.status === 'sold') return { ok: false, error: 'No active player on the block' };
  if (teamIdx < 0 || teamIdx >= room.teams.length) return { ok: false, error: 'Invalid team' };
  if (teamIdx === room.leadingTeamIdx && room.hasBids) {
    return { ok: false, error: `${room.teams[teamIdx].short} already leads the bidding` };
  }

  const bidPrice = getNextBidAmount(room, player);
  const team = room.teams[teamIdx];
  const check = canTeamBid(room, team, player, bidPrice);
  if (!check.ok) return { ok: false, error: `${team.short}: ${check.reason}` };

  room.hasBids = true;
  room.currentBid = bidPrice;
  room.leadingTeamIdx = teamIdx;
  room.passedTeams.delete(team.short);
  room.timer = room.timerSec;
  room.aiNextBidAt = Date.now() + 2000 + Math.floor(Math.random() * 1400);
  room.lastActivityAt = Date.now();

  pushActivity(room, {
    type: 'bid',
    teamShort: team.short,
    teamColor: team.accent,
    teamBg: team.bg,
    title: actorName ? `${team.name} (${actorName})` : team.name,
    subtitle: `bid on ${player.name}`,
    amount: formatAmount(bidPrice),
    time: 'Now',
  });

  broadcast(room, 'state', serializeRoom(room));
  return { ok: true };
}

function settleSold(room, auto = false) {
  if (room.lotSettled) return { ok: false, error: 'Lot already settled' };
  const player = getPlayer(room, room.currentPlayerId);
  if (!player) return { ok: false, error: 'No player on the block' };
  if (!room.hasBids || room.leadingTeamIdx < 0) {
    return { ok: false, error: 'Place an opening bid before selling' };
  }
  const team = room.teams[room.leadingTeamIdx];
  const check = canTeamBid(room, team, player, room.currentBid);
  if (!check.ok) return { ok: false, error: check.reason };

  room.lotSettled = true;
  player.status = 'sold';
  player.soldTo = team.short;
  player.soldPrice = room.currentBid;
  team.purse = round2(team.purse - room.currentBid);
  team.spent = round2(team.spent + room.currentBid);
  team.bought.push({ ...player, soldPrice: room.currentBid });
  room.lastActivityAt = Date.now();

  pushActivity(room, {
    type: 'sold',
    teamShort: team.short,
    teamColor: team.accent,
    teamBg: team.bg,
    title: `${player.name} → ${team.short}`,
    subtitle: auto ? `Hammer fell · ${team.name}` : `Sold to ${team.name}`,
    amount: formatAmount(room.currentBid),
    time: 'Now',
  });

  broadcast(room, 'hammer', {
    outcome: 'sold',
    playerName: player.name,
    teamName: team.name,
    teamShort: team.short,
    price: room.currentBid,
  });
  broadcast(room, 'state', serializeRoom(room));

  if (auto) {
    room.advanceTimeout = setTimeout(() => {
      advanceQueue(room, 1);
      broadcast(room, 'state', serializeRoom(room));
    }, 2800);
  }
  return { ok: true };
}

function settleUnsold(room, auto = false) {
  if (room.lotSettled) return { ok: false, error: 'Lot already settled' };
  const player = getPlayer(room, room.currentPlayerId);
  if (!player) return { ok: false, error: 'No player on the block' };

  room.lotSettled = true;
  player.status = 'unsold';
  player.soldTo = null;
  player.soldPrice = null;
  room.lastActivityAt = Date.now();

  pushActivity(room, {
    type: 'unsold',
    teamShort: '—',
    teamColor: '#fca5a5',
    teamBg: '#3a2228',
    title: player.name,
    subtitle: auto ? 'Timer expired · Marked unsold' : 'Marked unsold',
    amount: formatAmount(player.basePrice),
    time: 'Now',
  });

  advanceQueue(room, 1);
  broadcast(room, 'state', serializeRoom(room));
  return { ok: true };
}

function advanceQueue(room, step = 1) {
  const queue = getQueuePlayers(room);
  if (!queue.length) {
    nominatePlayer(room, null);
    return;
  }
  const curIdx = queue.findIndex((p) => p.id === room.currentPlayerId);
  if (curIdx === -1) {
    nominatePlayer(room, queue[0].id);
    return;
  }
  const nextIdx = (curIdx + step + queue.length) % queue.length;
  nominatePlayer(room, queue[nextIdx].id);
}

function startRoomTick(room) {
  clearInterval(room.tickHandle);
  room.tickHandle = setInterval(() => {
    if (room.paused || !room.currentPlayerId || room.lotSettled) return;
    if (room.streams.size === 0 && Date.now() - room.createdAt > 15000) {
      // Don't waste CPU ticking an empty room after initial grace window
      return;
    }

    room.timer = Math.max(0, room.timer - 1);

    // AI Coach bidding for unclaimed teams
    const now = Date.now();
    if (room.aiFill && room.timer > 1 && now >= room.aiNextBidAt) {
      const player = getPlayer(room, room.currentPlayerId);
      if (player && player.status !== 'sold') {
        const nextPrice = getNextBidAmount(room, player);
        const humanClaimed = new Set();
        for (const p of room.participants.values()) {
          if (p.online && p.teamShort && p.teamShort !== 'HOST' && p.teamShort !== 'SPECTATOR') {
            humanClaimed.add(p.teamShort);
          }
        }
        if (nextPrice <= room.autoMaxValuation) {
          const eligibleAi = room.teams
            .map((t, idx) => ({ t, idx }))
            .filter(({ t, idx }) =>
              !humanClaimed.has(t.short) &&
              idx !== room.leadingTeamIdx &&
              !room.passedTeams.has(t.short) &&
              canTeamBid(room, t, player, nextPrice).ok
            );
          if (eligibleAi.length && Math.random() < 0.72) {
            eligibleAi.sort((a, b) => (b.t.purse - a.t.purse) + (Math.random() - 0.5) * 14);
            placeBid(room, eligibleAi[0].idx, 'AI Coach');
            return;
          }
        }
        room.aiNextBidAt = now + 2200;
      }
    }

    if (room.timer === 0) {
      if (room.hasBids && room.leadingTeamIdx >= 0) {
        settleSold(room, true);
      } else {
        settleUnsold(room, true);
      }
      return;
    }

    broadcast(room, 'tick', { timer: room.timer });
  }, 1000);
}

function serializeRoom(room) {
  const participants = [...room.participants.values()].map((p) => ({
    id: p.id,
    name: p.name,
    teamShort: p.teamShort,
    isHost: p.isHost,
    online: p.online,
  }));

  return {
    code: room.code,
    hostId: room.hostId,
    isPublic: room.isPublic,
    aiFill: room.aiFill,
    timerSec: room.timerSec,
    mode: room.mode,
    season: room.season,
    teams: room.teams,
    players: room.players,
    activeCategory: room.activeCategory,
    currentPlayerId: room.currentPlayerId,
    hasBids: room.hasBids,
    currentBid: room.currentBid,
    increment: room.increment,
    leadingTeamIdx: room.leadingTeamIdx,
    paused: room.paused,
    lotSettled: room.lotSettled,
    timer: room.timer,
    passedTeams: [...room.passedTeams],
    activity: room.activity,
    participants,
    chat: room.chat.slice(-40),
  };
}

function serializeRoomSummary(room) {
  const takenTeams = [];
  let onlineCount = 0;
  for (const p of room.participants.values()) {
    if (p.online) onlineCount++;
    if (p.teamShort && p.teamShort !== 'HOST' && p.teamShort !== 'SPECTATOR') {
      takenTeams.push({ teamShort: p.teamShort, name: p.name, online: p.online });
    }
  }
  const soldCount = room.players.filter((p) => p.status === 'sold').length;
  return {
    code: room.code,
    seasonTitle: room.season.title,
    mode: room.mode,
    aiFill: room.aiFill,
    isPublic: room.isPublic,
    onlineCount,
    soldCount,
    totalPlayers: room.players.length,
    takenTeams,
    teams: room.teams.map((t) => ({
      short: t.short,
      name: t.name,
      color: t.color,
      accent: t.accent,
      bg: t.bg,
      purse: t.purse,
    })),
    participants: [...room.participants.values()].map((p) => ({
      name: p.name,
      teamShort: p.teamShort,
      isHost: p.isHost,
      online: p.online,
    })),
  };
}

function broadcast(room, event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const [cid, res] of room.streams.entries()) {
    try {
      res.write(payload);
    } catch {
      room.streams.delete(cid);
    }
  }
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) {
        reject(new Error('Body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

// Keepalive ping & inactive room pruning
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms.entries()) {
    for (const res of room.streams.values()) {
      try {
        res.write(': ping\n\n');
      } catch { /* ignore */ }
    }
    if (room.streams.size === 0 && now - room.lastActivityAt > 6 * 3600 * 1000) {
      clearInterval(room.tickHandle);
      clearTimeout(room.advanceTimeout);
      rooms.delete(code);
    }
  }
}, 15000);

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  // API Routes
  if (pathname === '/api/health' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, rooms: rooms.size });
  }

  if (pathname === '/api/rooms' && req.method === 'GET') {
    const publicRooms = [...rooms.values()]
      .filter((r) => r.isPublic)
      .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
      .slice(0, 12)
      .map(serializeRoomSummary);
    return sendJson(res, 200, { rooms: publicRooms });
  }

  if (pathname === '/api/rooms' && req.method === 'POST') {
    try {
      const body = await readJson(req);
      const { room, hostId } = createRoom(body || {});
      return sendJson(res, 201, {
        code: room.code,
        clientId: hostId,
        isHost: true,
        myTeam: room.participants.get(hostId).teamShort,
        state: serializeRoom(room),
      });
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }

  const roomMatch = pathname.match(/^\/api\/rooms\/([A-Z0-9]{4,8})(?:\/(join|stream|action))?$/i);
  if (roomMatch) {
    const code = roomMatch[1].toUpperCase();
    const sub = roomMatch[2] || '';
    const room = rooms.get(code);
    if (!room) {
      return sendJson(res, 404, { error: `Room ${code} not found or expired` });
    }

    if (!sub && req.method === 'GET') {
      return sendJson(res, 200, serializeRoomSummary(room));
    }

    if (sub === 'join' && req.method === 'POST') {
      try {
        const body = await readJson(req);
        const name = String(body.name || 'Guest Owner').trim().slice(0, 28) || 'Guest Owner';
        const requestedTeam = String(body.teamShort || 'SPECTATOR').toUpperCase();
        const existingId = body.clientId && room.participants.has(body.clientId) ? body.clientId : null;

        // Check if requested team is valid & unclaimed
        if (requestedTeam !== 'SPECTATOR' && requestedTeam !== 'HOST') {
          const validTeam = room.teams.some((t) => t.short === requestedTeam);
          if (!validTeam) return sendJson(res, 400, { error: 'Invalid franchise selected' });
          const takenBy = [...room.participants.values()].find(
            (p) => p.teamShort === requestedTeam && p.id !== existingId && p.online
          );
          if (takenBy) {
            return sendJson(res, 409, { error: `${requestedTeam} is already claimed by ${takenBy.name}` });
          }
        }

        const clientId = existingId || crypto.randomUUID();
        const prev = room.participants.get(clientId);
        const isHost = prev ? prev.isHost : false;
        const participant = {
          id: clientId,
          name,
          teamShort: requestedTeam === 'HOST' && !isHost ? 'SPECTATOR' : requestedTeam,
          isHost,
          online: true,
          joinedAt: prev ? prev.joinedAt : Date.now(),
        };
        room.participants.set(clientId, participant);
        room.lastActivityAt = Date.now();

        if (!prev) {
          room.chat.push({
            id: crypto.randomUUID(),
            sender: 'Room System',
            teamShort: participant.teamShort,
            text: `${name} joined as ${participant.teamShort === 'SPECTATOR' ? 'Spectator' : participant.teamShort}`,
            ts: Date.now(),
          });
        }

        broadcast(room, 'state', serializeRoom(room));
        return sendJson(res, 200, {
          code: room.code,
          clientId,
          isHost,
          myTeam: participant.teamShort,
          state: serializeRoom(room),
        });
      } catch (e) {
        return sendJson(res, 400, { error: e.message });
      }
    }

    if (sub === 'stream' && req.method === 'GET') {
      const clientId = url.searchParams.get('clientId') || '';
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      if (clientId && room.participants.has(clientId)) {
        room.participants.get(clientId).online = true;
      }
      room.streams.set(clientId || crypto.randomUUID(), res);
      res.write(`event: state\ndata: ${JSON.stringify(serializeRoom(room))}\n\n`);
      broadcast(room, 'state', serializeRoom(room));

      req.on('close', () => {
        if (clientId && room.streams.get(clientId) === res) {
          room.streams.delete(clientId);
          if (room.participants.has(clientId)) {
            room.participants.get(clientId).online = false;
            broadcast(room, 'state', serializeRoom(room));
          }
        }
      });
      return;
    }

    if (sub === 'action' && req.method === 'POST') {
      try {
        const body = await readJson(req);
        const { clientId, type, payload = {} } = body;
        const actor = room.participants.get(clientId);
        if (!actor) return sendJson(res, 403, { error: 'Join the room first' });
        room.lastActivityAt = Date.now();

        if (type === 'chat') {
          const text = String(payload.text || '').trim().slice(0, 240);
          if (!text) return sendJson(res, 400, { error: 'Empty message' });
          const msg = {
            id: crypto.randomUUID(),
            sender: actor.name,
            teamShort: actor.teamShort,
            text,
            ts: Date.now(),
          };
          room.chat.push(msg);
          if (room.chat.length > 60) room.chat = room.chat.slice(-60);
          broadcast(room, 'state', serializeRoom(room));
          return sendJson(res, 200, { ok: true });
        }

        if (type === 'bid') {
          let teamIdx = -1;
          if (typeof payload.teamIdx === 'number') {
            const targetTeam = room.teams[payload.teamIdx];
            if (!targetTeam) return sendJson(res, 400, { error: 'Invalid team' });
            const claimedByOther = [...room.participants.values()].some(
              (p) => p.online && p.teamShort === targetTeam.short && p.id !== actor.id
            );
            if (actor.teamShort === targetTeam.short || (actor.isHost && !claimedByOther)) {
              teamIdx = payload.teamIdx;
            } else {
              return sendJson(res, 403, { error: `You can only bid for your franchise (${actor.teamShort})` });
            }
          } else {
            teamIdx = room.teams.findIndex((t) => t.short === actor.teamShort);
            if (teamIdx < 0) return sendJson(res, 403, { error: 'Spectators cannot place bids. Claim a franchise to bid.' });
          }
          const r = placeBid(room, teamIdx, actor.name);
          return sendJson(res, r.ok ? 200 : 400, r);
        }

        if (type === 'pass') {
          if (actor.teamShort && actor.teamShort !== 'HOST' && actor.teamShort !== 'SPECTATOR') {
            room.passedTeams.add(actor.teamShort);
            broadcast(room, 'state', serializeRoom(room));
            return sendJson(res, 200, { ok: true });
          }
          return sendJson(res, 400, { error: 'Only franchise owners can pass' });
        }

        if (type === 'switchTeam') {
          const nextTeam = String(payload.teamShort || 'SPECTATOR').toUpperCase();
          if (nextTeam !== 'SPECTATOR' && nextTeam !== 'HOST') {
            const valid = room.teams.some((t) => t.short === nextTeam);
            if (!valid) return sendJson(res, 400, { error: 'Invalid team' });
            const taken = [...room.participants.values()].find(
              (p) => p.online && p.teamShort === nextTeam && p.id !== actor.id
            );
            if (taken) return sendJson(res, 409, { error: `${nextTeam} is already claimed by ${taken.name}` });
          }
          actor.teamShort = nextTeam === 'HOST' && !actor.isHost ? 'SPECTATOR' : nextTeam;
          broadcast(room, 'state', serializeRoom(room));
          return sendJson(res, 200, { ok: true, myTeam: actor.teamShort });
        }

        // Host-only controls
        if (!actor.isHost) {
          return sendJson(res, 403, { error: 'Only the room host can perform this action' });
        }

        if (type === 'pause') {
          room.paused = !room.paused;
          broadcast(room, 'state', serializeRoom(room));
          return sendJson(res, 200, { ok: true, paused: room.paused });
        }
        if (type === 'sell') {
          const r = settleSold(room, false);
          return sendJson(res, r.ok ? 200 : 400, r);
        }
        if (type === 'unsold') {
          const r = settleUnsold(room, false);
          return sendJson(res, r.ok ? 200 : 400, r);
        }
        if (type === 'next' || type === 'prev') {
          advanceQueue(room, type === 'prev' ? -1 : 1);
          broadcast(room, 'state', serializeRoom(room));
          return sendJson(res, 200, { ok: true });
        }
        if (type === 'setCategory') {
          room.activeCategory = String(payload.category || 'ALL');
          const q = getQueuePlayers(room);
          if (q.length && !q.some((p) => p.id === room.currentPlayerId)) {
            nominatePlayer(room, q[0].id);
          }
          broadcast(room, 'state', serializeRoom(room));
          return sendJson(res, 200, { ok: true });
        }
        if (type === 'nominate') {
          const pl = getPlayer(room, payload.playerId);
          if (!pl || pl.status === 'sold') return sendJson(res, 400, { error: 'Player unavailable' });
          room.activeCategory = pl.status === 'unsold' ? 'UNSOLD' : 'ALL';
          nominatePlayer(room, pl.id);
          broadcast(room, 'state', serializeRoom(room));
          return sendJson(res, 200, { ok: true });
        }
        if (type === 'setIncrement') {
          const val = Number(payload.increment);
          if (val >= 0.05 && val <= 2) {
            room.increment = round2(val);
            broadcast(room, 'state', serializeRoom(room));
          }
          return sendJson(res, 200, { ok: true });
        }
        if (type === 'toggleAi') {
          room.aiFill = Boolean(payload.aiFill);
          room.aiNextBidAt = Date.now() + 1800;
          broadcast(room, 'state', serializeRoom(room));
          return sendJson(res, 200, { ok: true });
        }
        if (type === 'switchFormat') {
          const m = payload.mode === 'mini' ? 'mini' : 'mega';
          initRoomSeason(room, m);
          broadcast(room, 'state', serializeRoom(room));
          return sendJson(res, 200, { ok: true });
        }
        if (type === 'reset') {
          initRoomSeason(room, room.mode);
          broadcast(room, 'state', serializeRoom(room));
          return sendJson(res, 200, { ok: true });
        }

        return sendJson(res, 400, { error: 'Unknown action type' });
      } catch (e) {
        return sendJson(res, 400, { error: e.message });
      }
    }
  }

  // Static files
  let relPath = pathname === '/' ? '/index.html' : pathname;
  const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  const filePath = path.join(ROOT, safePath);
  if (!filePath.startsWith(ROOT) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    // SPA fallback to index.html for clean URLs
    const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'));
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(indexHtml);
  }

  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
});

server.listen(PORT, HOST, () => {
  const nets = os.networkInterfaces();
  const lanIps = [];
  for (const list of Object.values(nets)) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal) lanIps.push(net.address);
    }
  }
  console.log(`Boundary IPL Auction Server running!`);
  console.log(`  Local:   http://localhost:${PORT}`);
  for (const ip of lanIps) {
    console.log(`  Network: http://${ip}:${PORT}`);
  }
});
