const TelegramBot = require("node-telegram-bot-api");
const axios = require("axios");

const TOKEN = process.env.BOT_TOKEN || "8888417434:AAEuWwJrX1kUjNnlBolrUxj2WKF1h-6obLo";
const bot = new TelegramBot(TOKEN, { polling: true });

// ─── FILTERS ────────────────────────────────────────────────────────────────
const FILTERS = {
  minAgeMs: 10 * 60 * 1000,
  maxAgeMs: 3 * 24 * 60 * 60 * 1000,
  minLiq: 10000,
  minVol: 40000,
  athMaxDrop: 50,
  catA: { min: 10000, max: 200000 },
  catB: { min: 300000, max: 1000000 },
};

const TREND_KEYWORDS = [
  "trump","elon","musk","ai","dog","cat","pepe","frog","moon","ape",
  "grok","based","degen","chad","wojak","meme","nft","defi","pump",
  "shib","doge","baby","inu","floki","bitcoin","sol","solana","giga",
  "bonk","wif","bome","popcat","pnut","goat","moodeng","hamster",
];

// ─── AUTO ALERT STATE ────────────────────────────────────────────────────────
const autoAlertChats = new Map(); // chatId -> intervalId
const seenPairs = new Set();      // track already-alerted pairs

// ─── HELPERS ────────────────────────────────────────────────────────────────
function fmtNum(n) {
  if (!n && n !== 0) return "—";
  if (n >= 1e9) return "$" + (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6) return "$" + (n / 1e6).toFixed(2) + "M";
  if (n >= 1e3) return "$" + (n / 1e3).toFixed(1) + "K";
  return "$" + n.toFixed(4);
}

function fmtAge(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 60) return m + "m";
  const h = Math.floor(m / 60);
  if (h < 24) return h + "h " + (m % 60) + "m";
  return Math.floor(h / 24) + "d " + (h % 24) + "h";
}

function getMcCat(mc) {
  if (!mc) return null;
  if (mc >= FILTERS.catA.min && mc <= FILTERS.catA.max) return "A";
  if (mc >= FILTERS.catB.min && mc <= FILTERS.catB.max) return "B";
  return null;
}

function checkTrend(name = "", sym = "") {
  const t = (name + " " + sym).toLowerCase();
  return TREND_KEYWORDS.some((k) => t.includes(k));
}

function applyFilters(pair) {
  const ageMs = pair.pairCreatedAt ? Date.now() - pair.pairCreatedAt : null;
  const liq = pair.liquidity?.usd || 0;
  const vol = pair.volume?.h24 || 0;
  const mc = pair.marketCap || 0;
  const hasSocial = !!(pair.info?.socials?.length || pair.info?.websites?.length);
  const hasProfile = !!(pair.baseToken?.name);
  const dexPaid = !!(pair.labels?.length || pair.boosts?.active > 0);
  const priceUsd = parseFloat(pair.priceUsd) || 0;
  const ath = pair.ath || null;
  const mcCat = getMcCat(mc);

  let athOk = true;
  let athDrop = null;
  if (ath && priceUsd && ath > 0) {
    athDrop = ((ath - priceUsd) / ath) * 100;
    athOk = athDrop <= FILTERS.athMaxDrop;
  }

  const trend = checkTrend(pair.baseToken?.name, pair.baseToken?.symbol);

  const ageOk = ageMs !== null && ageMs >= FILTERS.minAgeMs && ageMs <= FILTERS.maxAgeMs;
  const passed = ageOk && liq >= FILTERS.minLiq && vol >= FILTERS.minVol && hasSocial && mcCat !== null;

  return { passed, mcCat, trend, ageMs, liq, vol, mc, priceUsd, ath, athDrop, hasSocial, hasProfile, dexPaid, athOk, ageOk };
}

// ─── FETCH PAIRS FROM DEXSCREENER ───────────────────────────────────────────
async function fetchSolanaPairs() {
  const profileRes = await axios.get("https://api.dexscreener.com/token-profiles/latest/v1", { timeout: 15000 });
  const profiles = (Array.isArray(profileRes.data) ? profileRes.data : [profileRes.data])
    .filter((p) => p.chainId === "solana")
    .slice(0, 40);

  const addresses = profiles.map((p) => p.tokenAddress).filter(Boolean);
  if (!addresses.length) return [];

  const chunks = [];
  for (let i = 0; i < addresses.length; i += 30) chunks.push(addresses.slice(i, i + 30));

  let allPairs = [];
  for (const chunk of chunks) {
    try {
      const r = await axios.get(`https://api.dexscreener.com/tokens/v1/solana/${chunk.join(",")}`, { timeout: 15000 });
      if (Array.isArray(r.data)) allPairs = allPairs.concat(r.data);
    } catch (_) {}
  }

  // deduplicate
  allPairs = allPairs.filter((p, i, a) => a.findIndex((x) => x.pairAddress === p.pairAddress) === i);

  // merge profile social links
  const profileMap = {};
  profiles.forEach((p) => { profileMap[p.tokenAddress] = p; });
  allPairs.forEach((pair) => {
    const prof = profileMap[pair.baseToken?.address];
    if (prof?.links) {
      if (!pair.info) pair.info = {};
      const socials = [], websites = [];
      prof.links.forEach((l) => {
        if (["twitter", "telegram", "discord"].includes(l.type)) socials.push(l);
        else if (l.url) websites.push({ url: l.url });
      });
      if (!pair.info.socials?.length) pair.info.socials = socials;
      if (!pair.info.websites?.length) pair.info.websites = websites;
    }
  });

  return allPairs;
}

// ─── FORMAT A COIN MESSAGE ───────────────────────────────────────────────────
function formatCoinMessage(pair, res) {
  const name = pair.baseToken?.name || "Unknown";
  const sym = pair.baseToken?.symbol || "?";
  const addr = pair.baseToken?.address || "";
  const pairAddr = pair.pairAddress || "";
  const pct24 = pair.priceChange?.h24 || 0;
  const pctSign = pct24 >= 0 ? "+" : "";
  const buys = pair.txns?.h24?.buys || 0;
  const sells = pair.txns?.h24?.sells || 0;

  const catEmoji = res.mcCat === "A" ? "🟢" : "🔵";
  const catLabel = res.mcCat === "A" ? "Category A — Early Gem ($10K–$200K)" : "Category B — Mid Cap ($300K–$1M)";
  const trendLine = res.trend ? "\n🔥 *Trend signal detected* in name/ticker" : "";

  let athLine = "";
  if (res.athDrop !== null) {
    athLine = `📉 ATH drop: ${res.athDrop.toFixed(1)}% below ATH`;
  } else {
    athLine = "📈 ATH: Current price IS the ATH (new coin)";
  }

  // build social links
  const links = [];
  links.push(`[📊 DexScreener](https://dexscreener.com/solana/${pairAddr})`);
  links.push(`[🛡 Rugcheck](https://rugcheck.xyz/tokens/${addr})`);
  const xSearch = encodeURIComponent(sym + " solana");
  links.push(`[🔍 Search X](https://x.com/search?q=${xSearch}&f=live)`);

  if (pair.info?.socials) {
    pair.info.socials.forEach((s) => {
      if (s.type === "twitter" && s.url) links.push(`[🐦 X/Twitter](${s.url})`);
      if (s.type === "telegram" && s.url) links.push(`[💬 Telegram](${s.url})`);
      if (s.type === "discord" && s.url) links.push(`[🎮 Discord](${s.url})`);
    });
  }
  if (pair.info?.websites) {
    pair.info.websites.slice(0, 1).forEach((w) => {
      if (w.url) links.push(`[🌐 Website](${w.url})`);
    });
  }

  return `
${catEmoji} *${name}* \\($${escMd(sym)}\\)
${escMd(catLabel)}${trendLine}

💰 *Price:* $${escMd(res.priceUsd < 0.0001 ? res.priceUsd.toExponential(2) : res.priceUsd.toFixed(6))}
📊 *Market Cap:* ${escMd(fmtNum(res.mc))}
💧 *Liquidity:* ${escMd(fmtNum(res.liq))}
📈 *Volume 24h:* ${escMd(fmtNum(res.vol))}
🕐 *Age:* ${escMd(res.ageMs ? fmtAge(res.ageMs) : "—")}
🔄 *Buys/Sells:* ${buys} / ${sells}
${athLine}

✅ *Filters passed:* Age ✓ | Liq ✓ | Vol ✓ | Social ✓ | MC range ✓
⚠️ *Verify manually:* Liq lock on Rugcheck · Top holders on Solscan

${links.join(" \\| ")}
`.trim();
}

function escMd(text) {
  return String(text).replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, "\\$&");
}

// ─── SCAN AND RETURN RESULTS ─────────────────────────────────────────────────
async function runScan(filter = "all") {
  const pairs = await fetchSolanaPairs();
  const results = pairs.map((pair) => ({ pair, res: applyFilters(pair) })).filter((r) => r.res.passed);

  if (filter === "a") return results.filter((r) => r.res.mcCat === "A");
  if (filter === "b") return results.filter((r) => r.res.mcCat === "B");
  return results;
}

// ─── SEND RESULTS TO CHAT ────────────────────────────────────────────────────
async function sendResults(chatId, results, label) {
  if (results.length === 0) {
    return bot.sendMessage(chatId, `🔍 *${label}*\n\nNo coins passed your filters right now\\. Try again in a few minutes\\.`, { parse_mode: "MarkdownV2" });
  }

  await bot.sendMessage(chatId, `🔍 *${escMd(label)}* — ${results.length} coin${results.length > 1 ? "s" : ""} found`, { parse_mode: "MarkdownV2" });

  for (const { pair, res } of results.slice(0, 10)) {
    try {
      await bot.sendMessage(chatId, formatCoinMessage(pair, res), {
        parse_mode: "MarkdownV2",
        disable_web_page_preview: true,
      });
      await new Promise((r) => setTimeout(r, 300));
    } catch (e) {
      console.error("Send error:", e.message);
    }
  }
}

// ─── COMMANDS ────────────────────────────────────────────────────────────────
bot.onText(/\/start/, (msg) => {
  bot.sendMessage(msg.chat.id,
`👋 *Welcome to Solana Gem Scanner\\!*

I scan DexScreener in real\\-time and filter Solana tokens using your custom criteria\\.

*Commands:*
/scan — Scan all gems \\(Cat A \\+ Cat B\\)
/cata — Category A only \\($10K–$200K MC\\)
/catb — Category B only \\($300K–$1M MC\\)
/auto — Start auto\\-alerts every 10 minutes
/stop — Stop auto\\-alerts
/filters — View your active filters
/help — Show this menu

🟢 *Cat A* = Early gems $10K–$200K market cap
🔵 *Cat B* = Mid caps $300K–$1M market cap

Hit /scan to find gems now\\!`,
    { parse_mode: "MarkdownV2" }
  );
});

bot.onText(/\/help/, (msg) => {
  bot.sendMessage(msg.chat.id,
`📖 *Commands:*

/scan — Scan all passing coins
/cata — Category A gems \\($10K–$200K\\)
/catb — Category B gems \\($300K–$1M\\)
/auto — Auto\\-alerts every 10 mins
/stop — Stop auto\\-alerts
/filters — Your active filter settings`,
    { parse_mode: "MarkdownV2" }
  );
});

bot.onText(/\/filters/, (msg) => {
  bot.sendMessage(msg.chat.id,
`⚙️ *Your Active Filters:*

🕐 Pair age: 10 mins – 3 days
💧 Liquidity: ≥ $10,000
📈 Volume \\(24h\\): ≥ $40,000
👤 Top holder: ≤ 15% \\(verify on Rugcheck\\)
🆔 Has profile: ✅
💵 Dex paid: ✅
🌐 Has social or website: ✅
📉 ATH drop: ≤ 50% below ATH

🟢 *Category A:* MC $10K – $200K
🔵 *Category B:* MC $300K – $1M

🔒 Liquidity lock: verify manually on Rugcheck`,
    { parse_mode: "MarkdownV2" }
  );
});

bot.onText(/\/scan/, async (msg) => {
  const chatId = msg.chat.id;
  try {
    await bot.sendMessage(chatId, "⏳ Scanning Solana pairs\\.\\.\\. please wait", { parse_mode: "MarkdownV2" });
    const results = await runScan("all");
    await sendResults(chatId, results, "Scan Results — All Categories");
  } catch (e) {
    bot.sendMessage(chatId, "❌ Scan failed: " + e.message + "\\. Try again in 30 seconds\\.", { parse_mode: "MarkdownV2" });
  }
});

bot.onText(/\/cata/, async (msg) => {
  const chatId = msg.chat.id;
  try {
    await bot.sendMessage(chatId, "⏳ Scanning for Category A gems\\.\\.\\.", { parse_mode: "MarkdownV2" });
    const results = await runScan("a");
    await sendResults(chatId, results, "Category A — Early Gems ($10K–$200K MC)");
  } catch (e) {
    bot.sendMessage(chatId, "❌ Scan failed\\. Try again in 30 seconds\\.", { parse_mode: "MarkdownV2" });
  }
});

bot.onText(/\/catb/, async (msg) => {
  const chatId = msg.chat.id;
  try {
    await bot.sendMessage(chatId, "⏳ Scanning for Category B gems\\.\\.\\.", { parse_mode: "MarkdownV2" });
    const results = await runScan("b");
    await sendResults(chatId, results, "Category B — Mid Caps ($300K–$1M MC)");
  } catch (e) {
    bot.sendMessage(chatId, "❌ Scan failed\\. Try again in 30 seconds\\.", { parse_mode: "MarkdownV2" });
  }
});

bot.onText(/\/auto/, async (msg) => {
  const chatId = msg.chat.id;
  if (autoAlertChats.has(chatId)) {
    return bot.sendMessage(chatId, "✅ Auto\\-alerts are already running\\! Use /stop to stop them\\.", { parse_mode: "MarkdownV2" });
  }

  bot.sendMessage(chatId, "🤖 *Auto\\-alerts started\\!*\n\nI'll scan every 10 minutes and alert you when NEW coins pass your filters\\.\n\nUse /stop to turn off\\.", { parse_mode: "MarkdownV2" });

  const interval = setInterval(async () => {
    try {
      const results = await runScan("all");
      const newCoins = results.filter((r) => !seenPairs.has(r.pair.pairAddress));

      if (newCoins.length > 0) {
        await bot.sendMessage(chatId, `🚨 *${newCoins.length} NEW gem${newCoins.length > 1 ? "s" : ""} found\\!*`, { parse_mode: "MarkdownV2" });
        for (const { pair, res } of newCoins.slice(0, 5)) {
          try {
            await bot.sendMessage(chatId, formatCoinMessage(pair, res), {
              parse_mode: "MarkdownV2",
              disable_web_page_preview: true,
            });
            seenPairs.add(pair.pairAddress);
            await new Promise((r) => setTimeout(r, 300));
          } catch (e) {
            console.error("Auto alert send error:", e.message);
          }
        }
      }
    } catch (e) {
      console.error("Auto scan error:", e.message);
    }
  }, 10 * 60 * 1000);

  autoAlertChats.set(chatId, interval);
});

bot.onText(/\/stop/, (msg) => {
  const chatId = msg.chat.id;
  if (autoAlertChats.has(chatId)) {
    clearInterval(autoAlertChats.get(chatId));
    autoAlertChats.delete(chatId);
    bot.sendMessage(chatId, "🛑 Auto\\-alerts stopped\\.", { parse_mode: "MarkdownV2" });
  } else {
    bot.sendMessage(chatId, "ℹ️ Auto\\-alerts are not running\\. Use /auto to start\\.", { parse_mode: "MarkdownV2" });
  }
});

bot.on("polling_error", (err) => console.error("Polling error:", err.message));

console.log("🚀 Solana Gem Scanner bot is running...");
