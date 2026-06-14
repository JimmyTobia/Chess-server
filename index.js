/**
 * Talking Chess Mania — Game Server
 * Node.js + Socket.IO + chess.js
 * 
 * Run: npm install && npm start
 * Docker: docker build -t chess-server . && docker run -p 3000:3000 chess-server
 */

const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const cors = require("cors");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");

const { MatchManager } = require("./src/matchManager");
const { AuthMiddleware } = require("./src/auth");
const { setupSocketHandlers } = require("./src/socketHandlers");
const { UserStore } = require("./src/userStore");
const { Matchmaking } = require("./src/matchmaking");

const PORT = process.env.PORT || 3000;
const app = express();
const httpServer = http.createServer(app);

// ── Security ────────────────────────────────────────────────────────────────
app.use(helmet());
app.use(cors({
  origin: process.env.ALLOWED_ORIGINS?.split(",") || "*",
  methods: ["GET", "POST"]
}));
app.use(express.json({ limit: "16kb" }));

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
});
app.use(limiter);

// ── REST API ─────────────────────────────────────────────────────────────────
const userStore = new UserStore();
const matchManager = new MatchManager();
const matchmaking = new Matchmaking(matchManager);

app.get("/health", (req, res) => {
  res.json({
    status: "ok",
    matches: matchManager.activeCount(),
    queue: matchmaking.queueSize(),
    uptime: process.uptime()
  });
});

// Auth routes
app.post("/auth/register", async (req, res) => {
  try {
    const { email, password, nickname } = req.body;
    if (!email || !password || !nickname) {
      return res.status(400).json({ error: "email, password, nickname required" });
    }
    const user = await userStore.register(email, password, nickname);
    res.json({ user: userStore.publicProfile(user), token: userStore.signToken(user.id) });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post("/auth/login", async (req, res) => {
  try {
    const { email, password } = req.body;
    const user = await userStore.login(email, password);
    res.json({ user: userStore.publicProfile(user), token: userStore.signToken(user.id) });
  } catch (e) {
    res.status(401).json({ error: "Invalid credentials" });
  }
});

app.get("/profile/:userId", AuthMiddleware(userStore), async (req, res) => {
  const user = await userStore.getById(req.params.userId);
  if (!user) return res.status(404).json({ error: "User not found" });
  res.json(userStore.publicProfile(user));
});

app.get("/profile", AuthMiddleware(userStore), async (req, res) => {
  const user = await userStore.getById(req.userId);
  res.json(userStore.publicProfile(user));
});

app.post("/profile/avatar", AuthMiddleware(userStore), async (req, res) => {
  const { avatarId } = req.body;
  await userStore.setAvatar(req.userId, avatarId);
  res.json({ ok: true });
});

// Friends routes
app.get("/friends", AuthMiddleware(userStore), async (req, res) => {
  const friends = await userStore.getFriends(req.userId);
  res.json({ friends });
});

app.post("/friends/add", AuthMiddleware(userStore), async (req, res) => {
  try {
    await userStore.addFriend(req.userId, req.body.targetId);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post("/friends/remove", AuthMiddleware(userStore), async (req, res) => {
  await userStore.removeFriend(req.userId, req.body.targetId);
  res.json({ ok: true });
});

// Match history
app.get("/matches/history", AuthMiddleware(userStore), async (req, res) => {
  const matches = await matchManager.getUserHistory(req.userId, 20);
  res.json({ matches });
});

// ── Socket.IO ────────────────────────────────────────────────────────────────
const io = new Server(httpServer, {
  cors: { origin: "*" },
  pingTimeout: 20000,
  pingInterval: 10000,
  maxHttpBufferSize: 1e5 // 100kb
});

// Socket auth middleware
io.use(async (socket, next) => {
  const token = socket.handshake.auth.token;
  if (!token) return next(new Error("No auth token"));
  try {
    const userId = userStore.verifyToken(token);
    socket.userId = userId;
    socket.user = await userStore.getById(userId);
    next();
  } catch {
    next(new Error("Invalid token"));
  }
});

setupSocketHandlers(io, matchManager, matchmaking, userStore);

// ── Start ────────────────────────────────────────────────────────────────────
httpServer.listen(PORT, () => {
  console.log(`\n🎮 Talking Chess Mania server running on :${PORT}`);
  console.log(`   Health: http://localhost:${PORT}/health\n`);
});

module.exports = { app, io };
