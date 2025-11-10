import { Router } from "express";
import { PrismaClient } from "@prisma/client";
import jwt from "jsonwebtoken";
import { Resend } from "resend";
import cookieParser from "cookie-parser";
import crypto from "crypto";
import { CreateOrderSchema } from "../types";
import Redis from "ioredis";
import axios from "axios";
import dotenv from "dotenv";
dotenv.config();

const router = Router();
const prisma = new PrismaClient({
  datasources: {
    db: {
      url: "postgresql://postgres:mysecretpassword@localhost:5432/exness_db?schema=public",
    },
  },
});

// Redis setup
const redis = new Redis();
const sub = new Redis();
const pendingResponses = new Map<string, (data: any) => void>();

sub.subscribe("trade_responses");
sub.on("message", (_, message) => {
  const parsed = JSON.parse(message);
  const cb = pendingResponses.get(parsed.userId);
  if (cb) {
    cb(parsed);
    pendingResponses.delete(parsed.userId);
  }
});

redis.on("connect", () => console.log("✅ Redis connected (Backend)"));
redis.on("error", (err) => console.error("Redis error:", err));

// Email + JWT config
const resend = new Resend(process.env.RESEND_API_KEY!);
const FRONTEND_URL = process.env.FRONTEND_URL || "http://localhost:5173";
const BACKEND_URL = process.env.BACKEND_URL || "http://localhost:3000";
const JWT_SECRET = process.env.JWT_SECRET || "123random";

/* ----------------- MAGIC LINK AUTH ----------------- */

// Signup → create user if not exists → send magic link
router.post("/signup", async (req, res) => {
  const { email } = req.body;
  if (!email) return res.status(400).json({ message: "Email required" });

  let user = await prisma.user.findUnique({ where: { email } });
  if (!user) {
    user = await prisma.user.create({
      data: { id: crypto.randomUUID(), email },
    });
  }

  const token = jwt.sign({ userId: user.id, email }, JWT_SECRET, {
    expiresIn: "15m",
  });
  const magicLink = `${BACKEND_URL}/api/v1/signin/post?token=${token}`;

  if (process.env.NODE_ENV === "production") {
    await resend.emails.send({
      from: "no-reply@exness.com",
      to: email,
      subject: "Login to Exness",
      html: `<a href="${magicLink}">Click here to login</a>`,
    });
  } else {
    console.log(`Magic link (dev): ${magicLink}`);
  }

  return res.status(200).json({ message: "Magic link sent to email" });
});

// Signin
router.post("/signin", async (req, res) => {
  const { email } = req.body;
  if (!email) return res.status(400).json({ message: "Email required" });

  const user = await prisma.user.findUnique({ where: { email } });
  if (!user)
    return res.status(404).json({ message: "User not found. Please signup first." });

  const token = jwt.sign({ userId: user.id, email }, JWT_SECRET, {
    expiresIn: "15m",
  });
  const magicLink = `${BACKEND_URL}/api/v1/signin/post?token=${token}`;

  if (process.env.NODE_ENV === "production") {
    await resend.emails.send({
      from: "no-reply@exness.com",
      to: email,
      subject: "Login to Exness",
      html: `<a href="${magicLink}">Click here to login</a>`,
    });
  } else {
    console.log(`Magic link (dev): ${magicLink}`);
  }

  return res.status(200).json({ message: "Magic link sent to email" });
});

// Magic link callback → set cookie → redirect
router.get("/signin/post", (req, res) => {
  const { token } = req.query;
  if (!token || typeof token !== "string") {
    return res.status(400).json({ message: "Token missing" });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET) as {
      userId: string;
      email: string;
    };
    res.cookie("auth_token", token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: 1000 * 60 * 60,
    });
    return res.redirect(FRONTEND_URL);
  } catch {
    return res.status(401).json({ message: "Invalid or expired token" });
  }
});

/* ----------------- AUTH MIDDLEWARE ----------------- */

function authMiddleware(req: any, res: any, next: any) {
  const token = req.cookies?.auth_token;
  if (!token) return res.status(401).json({ message: "Unauthorized" });

  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({ message: "Invalid token" });
  }
}

/* ----------------- NEW TRADE ROUTES (Engine Integration) ----------------- */

// Create order → Engine
router.post("/trade/create", authMiddleware, async (req: any, res) => {
  const parsed = CreateOrderSchema.safeParse(req.body);
  if (!parsed.success)
    return res.status(403).json({ message: "Incorrect inputs" });

  const { asset, type : orderType, margin, leverage, slippage } = parsed.data;
  const userId = req.user.userId;

  // Publish to Engine
  redis.publish(
    "trade_requests",
    JSON.stringify({
      type: "CREATE_ORDER",
      userId,
      asset,
      orderType,
      margin,
      leverage,
      slippage,
    })
  );

  const result = await new Promise((resolve) => {
    pendingResponses.set(userId, resolve);
  });

  return res.status(200).json(result);
});

// Close order
router.post("/trade/close", authMiddleware, async (req: any, res) => {
  const { orderId } = req.body;
  if (!orderId) return res.status(400).json({ message: "Missing orderId" });
  const userId = req.user.userId;

  redis.publish(
    "trade_requests",
    JSON.stringify({ type: "CLOSE_ORDER", userId, orderId })
  );

  const result = await new Promise((resolve) => {
    pendingResponses.set(userId, resolve);
  });

  return res.status(200).json(result);
});

/* ----------------- BALANCES & ASSETS ----------------- */

router.get("/balance/usd", authMiddleware, async (req: any, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.user.userId },
    select: { balance: true },
  });
  return res.status(200).json({ balance: user?.balance ?? 0 });
});

router.get("/balance", authMiddleware, async (req: any, res) => {
  const assets = await prisma.asset.findMany({
    select: { symbol: true, decimals: true },
  });
  // Dummy balances (replace with Engine data if needed)
  const balances = Object.fromEntries(
    assets.map((a) => [a.symbol, { balance: 0, decimals: a.decimals }])
  );
  return res.status(200).json(balances);
});

router.get("/supportedAssets", authMiddleware, async (_req, res) => {
  const assets = await prisma.asset.findMany({
    select: { symbol: true, name: true, imageUrl: true },
  });
  return res.status(200).json({ assets });
});
/* ----------------- PROXY CANDLES (Backpack) ----------------- */

router.get("/klines", async (req, res) => {
  const { asset } = req.query;
  if (!asset) return res.status(400).json({ error: "Missing asset parameter" });

  const now = Math.floor(Date.now() / 1000);
  const oneHourAgo = now - 3600; // last 1 hour

  try {
    const response = await fetch(
      `https://api.backpack.exchange/api/v1/klines?symbol=${asset}_USDC&interval=1m&startTime=${oneHourAgo}&endTime=${now}`
    );

    if (!response.ok) {
      const errorText = await response.text();
      return res.status(500).json({ error: "Failed to fetch klines", details: errorText });
    }

    const data = await response.json();
    return res.json(data);
  } catch (err) {
    return res.status(500).json({ error: "Failed to fetch klines", details: (err as Error).message });
  }
});

export default router;
