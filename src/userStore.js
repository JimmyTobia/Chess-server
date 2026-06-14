/**
 * UserStore — in-memory user store with JWT auth.
 * Replace with MongoDB/Postgres in production.
 * For Firebase Auth integration, swap verifyToken with Firebase Admin SDK.
 */

const crypto = require("crypto");
const jwt = require("jsonwebtoken");

const JWT_SECRET = process.env.JWT_SECRET || "chess-dev-secret-change-in-production";
const JWT_EXPIRES = "7d";

const BUILT_IN_AVATARS = [
  "avatar_crown", "avatar_knight", "avatar_pawn", "avatar_rook",
  "avatar_bishop", "avatar_queen", "avatar_castle", "avatar_horse"
];

class UserStore {
  constructor() {
    this._users = new Map(); // userId → user object
    this._emailIndex = new Map(); // email → userId
  }
  
  async register(email, password, nickname) {
    const emailNorm = email.toLowerCase().trim();
    if (this._emailIndex.has(emailNorm)) {
      throw new Error("Email already registered");
    }
    if (nickname.length < 2 || nickname.length > 20) {
      throw new Error("Nickname must be 2–20 characters");
    }
    
    const userId = crypto.randomUUID();
    const passwordHash = this._hash(password);
    
    const user = {
      id: userId,
      email: emailNorm,
      passwordHash,
      nickname: nickname.trim(),
      avatar: BUILT_IN_AVATARS[Math.floor(Math.random() * BUILT_IN_AVATARS.length)],
      elo: 1000,
      wins: 0,
      losses: 0,
      draws: 0,
      friends: [], // [userId]
      online: false,
      invisible: false,
      createdAt: Date.now(),
      settings: {
        soundOn: true,
        voiceOn: true,
        skipAudio: false,
        animationsOn: true,
        language: "en",
      }
    };
    
    this._users.set(userId, user);
    this._emailIndex.set(emailNorm, userId);
    return user;
  }
  
  async login(email, password) {
    const emailNorm = email.toLowerCase().trim();
    const userId = this._emailIndex.get(emailNorm);
    if (!userId) throw new Error("User not found");
    
    const user = this._users.get(userId);
    if (user.passwordHash !== this._hash(password)) throw new Error("Wrong password");
    return user;
  }
  
  async getById(userId) {
    return this._users.get(userId) || null;
  }
  
  async getFriends(userId) {
    const user = this._users.get(userId);
    if (!user) return [];
    return user.friends
      .map(fid => this._users.get(fid))
      .filter(Boolean)
      .map(f => ({
        userId: f.id,
        nickname: f.nickname,
        avatar: f.avatar,
        elo: f.elo,
        online: f.invisible ? false : f.online,
      }));
  }
  
  async addFriend(userId, targetId) {
    const user = this._users.get(userId);
    const target = this._users.get(targetId);
    if (!user || !target) throw new Error("User not found");
    if (!user.friends.includes(targetId)) user.friends.push(targetId);
    if (!target.friends.includes(userId)) target.friends.push(userId);
  }
  
  async removeFriend(userId, targetId) {
    const user = this._users.get(userId);
    if (user) user.friends = user.friends.filter(f => f !== targetId);
  }
  
  async setAvatar(userId, avatarId) {
    const user = this._users.get(userId);
    if (user) user.avatar = avatarId;
  }
  
  async setOnline(userId, online) {
    const user = this._users.get(userId);
    if (user) user.online = online;
  }
  
  async updateElo(userId, newElo) {
    const user = this._users.get(userId);
    if (user) user.elo = Math.max(100, newElo);
  }
  
  async recordResult(userId, result) {
    const user = this._users.get(userId);
    if (!user) return;
    if (result === "win") user.wins++;
    else if (result === "loss") user.losses++;
    else user.draws++;
  }
  
  publicProfile(user) {
    return {
      userId: user.id,
      nickname: user.nickname,
      avatar: user.avatar,
      elo: user.elo,
      wins: user.wins,
      losses: user.losses,
      draws: user.draws,
      online: user.invisible ? false : user.online,
      createdAt: user.createdAt,
    };
  }
  
  signToken(userId) {
    return jwt.sign({ sub: userId }, JWT_SECRET, { expiresIn: JWT_EXPIRES });
  }
  
  verifyToken(token) {
    const payload = jwt.verify(token, JWT_SECRET);
    return payload.sub;
  }
  
  _hash(password) {
    return crypto.createHash("sha256").update(password + JWT_SECRET).digest("hex");
  }
}

module.exports = { UserStore };
