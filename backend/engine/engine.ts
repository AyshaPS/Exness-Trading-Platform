// engine/engine.ts
import Redis from "ioredis";
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";

const redis = new Redis();
const sub = new Redis();
const prisma = new PrismaClient();

// 🧾 Engine state
const balances: Record<string, number> = { USD: 20000000 }; // $2000.00
const openOrders: Record<string, any> = {};
let offsetId = 0;

// ⚙️ Load the latest snapshot from DB at startup
async function loadLatestSnapshot() {
  try {
    const lastSnapshot = await prisma.snapshot.findFirst({
      orderBy: { createdAt: "desc" },
    });

    if (lastSnapshot) {
      Object.assign(balances, lastSnapshot.balances as Record<string, number>);
      Object.assign(openOrders, lastSnapshot.openOrders as Record<string, any>);
      offsetId = lastSnapshot.offsetId;
      console.log("✅ Loaded snapshot at offset:", offsetId);
    } else {
      console.log("⚠️ No snapshot found, starting fresh");
    }
  } catch (err) {
    console.error("❌ Error loading snapshot:", err);
  }
}

// 💾 Periodically save snapshots of balances & openOrders
async function saveSnapshot() {
  try {
    await prisma.snapshot.create({
      data: {
        balances,
        openOrders,
        offsetId,
      },
    });
    console.log("💾 Snapshot saved at offset:", offsetId);
  } catch (err) {
    console.error("❌ Error saving snapshot:", err);
  }
}

// Save snapshot every 60 seconds
setInterval(saveSnapshot, 60_000);

async function start() {
  await loadLatestSnapshot();
  await sub.subscribe("price_updates", "trade_requests");
  console.log("📡 Subscribed to price_updates and trade_requests");

  sub.on("message", (channel, message) => {
    if (channel === "price_updates") return; // handled before

    const msg = JSON.parse(message);
    offsetId++; // increase offset for each new message

    if (msg.type === "CREATE_ORDER") handleCreateOrder(msg);
    if (msg.type === "CLOSE_ORDER") handleCloseOrder(msg);
  });
}

function handleCreateOrder(msg: any) {
  const { userId, asset, type, margin, leverage } = msg;
  const exposure = margin * leverage;
  const orderId = randomUUID();

  if (balances.USD < margin) {
    redis.publish(
      "trade_responses",
      JSON.stringify({ userId, error: "Insufficient balance" })
    );
    return;
  }

  balances.USD -= margin;
  openOrders[orderId] = { asset, type, margin, leverage, exposure };

  redis.publish(
    "trade_responses",
    JSON.stringify({ userId, orderId })
  );

  console.log("📈 Created order:", orderId);
}

function handleCloseOrder(msg: any) {
  const { userId, orderId } = msg;
  const order = openOrders[orderId];
  if (!order) {
    redis.publish(
      "trade_responses",
      JSON.stringify({ userId, error: "Order not found" })
    );
    return;
  }

  balances.USD += order.margin; // simplistic — no PnL yet
  delete openOrders[orderId];

  redis.publish(
    "trade_responses",
    JSON.stringify({ userId, success: true })
  );

  console.log("📉 Closed order:", orderId);
}

start();
