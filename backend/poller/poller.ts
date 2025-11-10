// poller/poller.ts
import Redis from "ioredis";
import WebSocket from "ws";

// --- Redis setup ---
const redis = new Redis("redis://127.0.0.1:6379"); // explicit for clarity
redis.on("connect", () => console.log("✅ Connected to Redis"));
redis.on("error", (err) => console.error("Redis error:", err));

// --- Backpack WebSocket setup ---
const BACKPACK_WS_URL = "wss://ws.backpack.exchange";
const ws = new WebSocket(BACKPACK_WS_URL);

// Assets we want (USDC pairs)
const streams = [
  "trade.BTC_USDC",
  "trade.SOL_USDC",
  "trade.ETH_USDC",
];

// Store latest prices
const latestPrices: Record<string, { asset: string; price: number; decimal: number }> = {};

ws.on("open", () => {
  console.log("✅ Connected to Backpack WebSocket");

  // Subscribe to streams
  const subscribeMsg = {
    method: "SUBSCRIBE",
    params: streams,
  };

  ws.send(JSON.stringify(subscribeMsg));
  console.log("📤 Sent subscription:", subscribeMsg);
});

// --- Handle incoming messages ---
ws.on("message", (data) => {
  try {
    const msg = JSON.parse(data.toString());
    // console.log("📩 Raw WS message:", msg); // Uncomment for debugging

    if (msg.stream && msg.data) {
      const { stream, data: payload } = msg;

      const [type, market] = stream.split(".");
      const asset = market.split("_")[0]; // e.g. BTC

      // Backpack uses "p" for price (string)
      if (payload.p) {
        latestPrices[asset] = {
          asset,
          price: parseFloat(payload.p),
          decimal: 6, // USDC pairs use 6 decimals
        };
      }
    }
  } catch (err) {
    console.error("Failed to parse WS message:", err);
  }
});

// --- Publish to Redis every 100ms ---
setInterval(() => {
  const priceUpdates = Object.values(latestPrices);
  if (priceUpdates.length > 0) {
    const payload = JSON.stringify({ price_updates: priceUpdates });
    redis.publish("price_updates", payload);
    console.log("📢 Published:", payload); // 👈 add this for verification
  }
}, 100);

ws.on("error", console.error);
