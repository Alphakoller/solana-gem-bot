# Solana Gem Scanner Bot

Telegram bot that scans DexScreener for Solana tokens matching your custom filters.

## Commands
- `/scan` — Scan all gems (Cat A + Cat B)
- `/cata` — Category A only ($10K–$200K MC)
- `/catb` — Category B only ($300K–$1M MC)
- `/auto` — Auto-alerts every 10 minutes
- `/stop` — Stop auto-alerts
- `/filters` — View active filters
- `/help` — Help menu

## Deploy to GitHub + Render

### Step 1 — Push to GitHub
1. Go to github.com → click **New repository**
2. Name it `solana-gem-bot` → click **Create repository**
3. Upload all 3 files: `bot.js`, `package.json`, `render.yaml`
   - Click **uploading an existing file** → drag all 3 files → **Commit changes**

### Step 2 — Deploy on Render
1. Go to render.com → **New** → **Background Worker**
2. Connect your GitHub account → select `solana-gem-bot` repo
3. Settings:
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
4. Click **Create Background Worker**
5. Wait ~2 minutes for it to deploy
6. Open your Telegram bot and send `/start`

## Filters Active
- Pair age: 10 minutes – 3 days
- Liquidity: ≥ $10,000
- Volume (24h): ≥ $40,000
- Has social or website: ✅
- ATH drop: ≤ 50%
- Category A MC: $10K – $200K
- Category B MC: $300K – $1M
- Liquidity lock: verify manually on Rugcheck (link provided per coin)
- Top holders: verify manually on Solscan
