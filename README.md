# Boundary — IPL Multiplayer & AI Auction Room

Live IPL 2025 Mega Auction & IPL 2026 Mini Auction simulator with real-time multiplayer rooms (6-character room codes, shareable invite links, franchise claiming, spectator mode, live chat) and Solo vs AI mode.

## Run Locally (Multiplayer + LAN Access)

Requires Node.js 18+ (no `npm install` needed — zero external dependencies):

```bash
node server.js
```

Open `http://localhost:3000` in your browser, click **Host Live Room**, and share the generated invite link (`http://<your-ip>:3000/?room=XXXXXX`) with anyone on your Wi-Fi/LAN.

## Give Anyone on the Internet Access

Option A — **Instant Public URL (Quick Tunnel)**:
Run the server locally, then expose port `3000` using Cloudflare Tunnel (`cloudflared tunnel --url http://localhost:3000`) or `ngrok http 3000` and share the HTTPS link with friends anywhere.

Option B — **Free Permanent Cloud Hosting (Render / Railway / Fly.io)**:
1. Push this folder to a GitHub repository.
2. Connect the repo on [Render](https://render.com) (it reads `render.yaml` automatically) or Railway/Fly.io (`Dockerfile` / `npm start`).
3. Share the deployed URL — anyone can join public rooms or enter a 6-character room code from mobile or desktop with no login or download.
