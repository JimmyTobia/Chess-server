/**
 * MatchManager — stores and manages all active chess matches.
 * Single source of truth for game state on the server.
 */

const { Chess } = require("chess.js");
const { v4: uuidv4 } = require("uuid");

const MATCH_TIMEOUT_MS = 60 * 60 * 1000; // 1 hour max match duration
const TIMER_OPTIONS_SECONDS = { "20s": 20, "30s": 30, "60s": 60, "none": null };

class Match {
  constructor({ matchId, hostId, mode, timerOption, isRanked }) {
    this.matchId = matchId;
    this.hostId = hostId;
    this.mode = mode; // "public" | "private" | "bot"
    this.timerOption = timerOption; // "20s" | "30s" | "60s" | "none"
    this.timerSeconds = TIMER_OPTIONS_SECONDS[timerOption] ?? null;
    this.isRanked = isRanked;
    
    this.players = { white: null, black: null }; // { userId, socketId, nickname }
    this.chess = new Chess();
    this.fen = this.chess.fen();
    this.moveHistory = [];
    
    this.state = "waiting"; // "waiting" | "active" | "finished"
    this.result = null; // { winner: "white"|"black"|"draw", reason: string }
    
    this.timers = {
      white: this.timerSeconds ? this.timerSeconds * 1000 : null,
      black: this.timerSeconds ? this.timerSeconds * 1000 : null,
    };
    this._timerInterval = null;
    this._timerStarted = null;
    this._awaitingAudioEnd = false; // waiting for audio_end before starting timer
    
    this.createdAt = Date.now();
    this.startedAt = null;
    this.finishedAt = null;
    
    // Schedule cleanup
    this._cleanupTimeout = setTimeout(() => {
      if (this.state !== "finished") this.finish(null, "timeout");
    }, MATCH_TIMEOUT_MS);
    if (this._cleanupTimeout.unref) this._cleanupTimeout.unref();
  }
  
  assignPlayers(player1, player2) {
    const colors = Math.random() < 0.5 ? ["white", "black"] : ["black", "white"];
    this.players[colors[0]] = player1;
    this.players[colors[1]] = player2;
    this.state = "active";
    this.startedAt = Date.now();
  }
  
  getColorOfUser(userId) {
    if (this.players.white?.userId === userId) return "white";
    if (this.players.black?.userId === userId) return "black";
    return null;
  }
  
  currentTurn() {
    return this.chess.turn() === "w" ? "white" : "black";
  }
  
  applyMove(moveResult) {
    this.fen = moveResult.fen;
    this.chess.load(moveResult.fen);
    this.moveHistory.push({
      move: moveResult.move,
      fen: moveResult.fen,
      timestamp: Date.now(),
    });
  }
  
  // Timer management
  startTurnTimer(onTimeout) {
    if (!this.timerSeconds) return;
    this._awaitingAudioEnd = false;
    this._timerStarted = Date.now();
    
    this._timerInterval = setInterval(() => {
      if (this._awaitingAudioEnd) return; // paused for audio
      const color = this.currentTurn();
      const elapsed = Date.now() - this._timerStarted;
      this.timers[color] = Math.max(0, this.timers[color] - elapsed);
      this._timerStarted = Date.now();
      
      if (this.timers[color] <= 0) {
        clearInterval(this._timerInterval);
        onTimeout(color);
      }
    }, 500);
  }
  
  pauseTimerForAudio() {
    this._awaitingAudioEnd = true;
  }
  
  resumeTimerAfterAudio() {
    this._awaitingAudioEnd = false;
    this._timerStarted = Date.now();
  }
  
  stopTimer() {
    if (this._timerInterval) {
      clearInterval(this._timerInterval);
      this._timerInterval = null;
    }
  }
  
  finish(winner, reason) {
    if (this.state === "finished") return;
    this.state = "finished";
    this.result = { winner, reason };
    this.finishedAt = Date.now();
    this.stopTimer();
    clearTimeout(this._cleanupTimeout);
  }
  
  toPublicState() {
    return {
      matchId: this.matchId,
      players: {
        white: this.players.white ? { userId: this.players.white.userId, nickname: this.players.white.nickname } : null,
        black: this.players.black ? { userId: this.players.black.userId, nickname: this.players.black.nickname } : null,
      },
      fen: this.fen,
      currentTurn: this.currentTurn(),
      timers: this.timers,
      timerOption: this.timerOption,
      state: this.state,
      result: this.result,
      moveCount: this.moveHistory.length,
    };
  }
}

class MatchManager {
  constructor() {
    this._matches = new Map(); // matchId → Match
    this._userHistory = new Map(); // userId → [matchSummary]
  }
  
  createMatch({ hostId, mode = "public", timerOption = "none", isRanked = false } = {}) {
    const matchId = uuidv4();
    const match = new Match({ matchId, hostId, mode, timerOption, isRanked });
    this._matches.set(matchId, match);
    return match;
  }
  
  getMatch(matchId) {
    return this._matches.get(matchId) || null;
  }
  
  deleteMatch(matchId) {
    this._matches.delete(matchId);
  }
  
  activeCount() {
    return [...this._matches.values()].filter(m => m.state === "active").length;
  }
  
  recordHistory(match) {
    const summary = {
      matchId: match.matchId,
      white: match.players.white?.userId,
      black: match.players.black?.userId,
      result: match.result,
      duration: match.finishedAt - match.startedAt,
      moveCount: match.moveHistory.length,
      finishedAt: match.finishedAt,
    };
    
    for (const color of ["white", "black"]) {
      const uid = match.players[color]?.userId;
      if (!uid) continue;
      if (!this._userHistory.has(uid)) this._userHistory.set(uid, []);
      this._userHistory.get(uid).unshift(summary);
      // Keep last 50
      if (this._userHistory.get(uid).length > 50) {
        this._userHistory.get(uid).pop();
      }
    }
  }
  
  getUserHistory(userId, limit = 20) {
    return (this._userHistory.get(userId) || []).slice(0, limit);
  }
}

module.exports = { MatchManager, Match };
