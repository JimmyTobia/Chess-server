/**
 * Socket.IO event handlers for Talking Chess Mania.
 * 
 * Events (Client → Server):
 *   create_match, join_match, play_move, audio_end, resign, offer_draw,
 *   accept_draw, decline_draw, emoji_chat, ping, invite_friend, join_queue, leave_queue
 * 
 * Events (Server → Client):
 *   match_created, match_start, move_accepted, move_rejected, audio_start,
 *   game_over, draw_offered, draw_declined, emoji_received, pong,
 *   timer_update, player_disconnected, player_reconnected, error
 */

const { ChessValidator } = require("./chessValidator");

// Track which socket → which matches (for reconnection)
const socketMatchMap = new Map(); // socketId → Set<matchId>
const userSocketMap = new Map();  // userId → socketId

function setupSocketHandlers(io, matchManager, matchmaking, userStore) {
  
  io.on("connection", (socket) => {
    const { userId, user } = socket;
    console.log(`[WS] Connected: ${user.nickname} (${userId})`);
    
    // Register user socket
    userSocketMap.set(userId, socket.id);
    socketMatchMap.set(socket.id, new Set());
    
    // Update online status
    userStore.setOnline(userId, true).then(() => {
      broadcastPresence(io, userStore, userId, true);
    });
    
    // ── Matchmaking ─────────────────────────────────────────────────────────
    
    socket.on("join_queue", async (data) => {
      const { timerOption = "30s", isRanked = false } = data || {};
      
      if (isRanked && timerOption === "none") {
        return socket.emit("error", { code: "RANKED_REQUIRES_TIMER", message: "Ranked matches require a timer" });
      }
      
      const elo = (await userStore.getById(userId))?.elo || 1000;
      const result = matchmaking.joinQueue(userId, socket.id, user.nickname, elo, timerOption, isRanked);
      
      if (result.matched) {
        // Two players matched — start match
        const match = result.match;
        const { whitePlayer, blackPlayer } = result;
        
        // Join both players to the socket room
        socket.join(match.matchId);
        const opponentSocket = io.sockets.sockets.get(result.opponentSocketId);
        if (opponentSocket) opponentSocket.join(match.matchId);
        
        socketMatchMap.get(socket.id)?.add(match.matchId);
        if (result.opponentSocketId) {
          socketMatchMap.get(result.opponentSocketId)?.add(match.matchId);
        }
        
        io.to(match.matchId).emit("match_start", {
          matchId: match.matchId,
          white: { userId: whitePlayer.userId, nickname: whitePlayer.nickname },
          black: { userId: blackPlayer.userId, nickname: blackPlayer.nickname },
          timerOption: match.timerOption,
          isRanked: match.isRanked,
          fen: match.fen,
        });
      } else {
        socket.emit("queue_joined", { position: result.position, timerOption });
      }
    });
    
    socket.on("leave_queue", () => {
      matchmaking.leaveQueue(userId);
      socket.emit("queue_left", {});
    });
    
    // ── Private match ────────────────────────────────────────────────────────
    
    socket.on("create_match", (data) => {
      const { timerOption = "none", isRanked = false } = data || {};
      const match = matchManager.createMatch({
        hostId: userId,
        mode: "private",
        timerOption,
        isRanked,
      });
      socket.join(match.matchId);
      socketMatchMap.get(socket.id)?.add(match.matchId);
      socket.emit("match_created", { matchId: match.matchId, timerOption, isRanked });
    });
    
    socket.on("invite_friend", (data) => {
      const { matchId, friendId } = data || {};
      const friendSocketId = userSocketMap.get(friendId);
      if (!friendSocketId) {
        return socket.emit("error", { code: "FRIEND_OFFLINE", message: "Friend is offline" });
      }
      io.to(friendSocketId).emit("match_invite", {
        matchId,
        from: { userId, nickname: user.nickname },
      });
    });
    
    socket.on("join_match", async (data) => {
      const { matchId } = data || {};
      const match = matchManager.getMatch(matchId);
      if (!match) return socket.emit("error", { code: "MATCH_NOT_FOUND" });
      if (match.state !== "waiting") return socket.emit("error", { code: "MATCH_ALREADY_STARTED" });
      
      // Assign players
      const host = await userStore.getById(match.hostId);
      match.assignPlayers(
        { userId: match.hostId, socketId: null, nickname: host.nickname },
        { userId, socketId: socket.id, nickname: user.nickname }
      );
      
      socket.join(matchId);
      socketMatchMap.get(socket.id)?.add(matchId);
      
      io.to(matchId).emit("match_start", {
        matchId,
        white: { userId: match.players.white.userId, nickname: match.players.white.nickname },
        black: { userId: match.players.black.userId, nickname: match.players.black.nickname },
        timerOption: match.timerOption,
        isRanked: match.isRanked,
        fen: match.fen,
      });
    });
    
    // ── Game Events ──────────────────────────────────────────────────────────
    
    socket.on("play_move", (data) => {
      const { matchId, from, to, promotion, fen_before } = data || {};
      const match = matchManager.getMatch(matchId);
      
      if (!match) return socket.emit("move_rejected", { error: "Match not found" });
      if (match.state !== "active") return socket.emit("move_rejected", { error: "Match not active" });
      
      const playerColor = match.getColorOfUser(userId);
      if (!playerColor) return socket.emit("move_rejected", { error: "Not a player in this match" });
      if (playerColor !== match.currentTurn()) return socket.emit("move_rejected", { error: "Not your turn" });
      
      // Validate FEN matches server state (anti-cheat)
      if (fen_before && fen_before !== match.fen) {
        console.warn(`[CHEAT] FEN mismatch from ${userId} in match ${matchId}`);
        return socket.emit("move_rejected", { error: "State mismatch — possible desync" });
      }
      
      const result = ChessValidator.validateMove(match.fen, from, to, promotion);
      
      if (!result.valid) {
        return socket.emit("move_rejected", { error: result.error, from, to });
      }
      
      // Apply move
      match.applyMove(result);
      match.stopTimer();
      
      // Pause timer while audio plays
      match.pauseTimerForAudio();
      
      // Broadcast accepted move to both players
      io.to(matchId).emit("move_accepted", {
        matchId,
        move: result.move,
        fen_after: result.fen,
        situation: result.situation,
        currentTurn: match.currentTurn(),
        timers: match.timers,
      });
      
      // Trigger audio on both clients
      io.to(matchId).emit("audio_start", {
        matchId,
        piece: result.move.piece,
        situation: result.situation,
        color: playerColor,
        moveId: `${matchId}_${match.moveHistory.length}`,
      });
      
      // Handle game over
      if (result.isGameOver) {
        match.finish(result.winner, result.gameOverReason);
        matchManager.recordHistory(match);
        
        // Update ELO if ranked
        if (match.isRanked) {
          updateElo(userStore, match, result.winner);
        }
        
        io.to(matchId).emit("game_over", {
          matchId,
          winner: result.winner,
          reason: result.gameOverReason,
          finalFen: result.fen,
        });
      }
    });
    
    socket.on("audio_end", (data) => {
      const { matchId, moveId } = data || {};
      const match = matchManager.getMatch(matchId);
      if (!match || match.state !== "active") return;
      
      // Resume timer now that audio finished on this client
      match.resumeTimerAfterAudio();
      
      if (match.timerSeconds) {
        match.startTurnTimer((timedOutColor) => {
          match.finish(timedOutColor === "white" ? "black" : "white", "timeout");
          matchManager.recordHistory(match);
          if (match.isRanked) updateElo(userStore, match, match.result.winner);
          io.to(matchId).emit("game_over", {
            matchId,
            winner: match.result.winner,
            reason: "timeout",
          });
        });
        
        io.to(matchId).emit("timer_update", {
          matchId,
          timers: match.timers,
          activeColor: match.currentTurn(),
        });
      }
    });
    
    socket.on("resign", (data) => {
      const { matchId } = data || {};
      const match = matchManager.getMatch(matchId);
      if (!match || match.state !== "active") return;
      
      const playerColor = match.getColorOfUser(userId);
      if (!playerColor) return;
      
      const winner = playerColor === "white" ? "black" : "white";
      match.finish(winner, "resignation");
      matchManager.recordHistory(match);
      if (match.isRanked) updateElo(userStore, match, winner);
      
      io.to(matchId).emit("game_over", {
        matchId, winner, reason: "resignation",
        resignedBy: playerColor,
      });
    });
    
    socket.on("offer_draw", (data) => {
      const { matchId } = data || {};
      const match = matchManager.getMatch(matchId);
      if (!match || match.state !== "active") return;
      const playerColor = match.getColorOfUser(userId);
      if (!playerColor) return;
      
      socket.to(matchId).emit("draw_offered", { matchId, by: playerColor });
    });
    
    socket.on("accept_draw", (data) => {
      const { matchId } = data || {};
      const match = matchManager.getMatch(matchId);
      if (!match || match.state !== "active") return;
      
      match.finish("draw", "agreement");
      matchManager.recordHistory(match);
      io.to(matchId).emit("game_over", { matchId, winner: "draw", reason: "agreement" });
    });
    
    socket.on("decline_draw", (data) => {
      const { matchId } = data || {};
      socket.to(matchId).emit("draw_declined", { matchId });
    });
    
    socket.on("emoji_chat", (data) => {
      const { matchId, emoji } = data || {};
      // Allowlist of safe emoji
      const ALLOWED = ["👋","😂","👍","🤔","😮","🎉","😤","🙏","😅","🫡"];
      if (!ALLOWED.includes(emoji)) return;
      socket.to(matchId).emit("emoji_received", { emoji, from: userId });
    });
    
    socket.on("ping", () => socket.emit("pong", { ts: Date.now() }));
    
    // ── Disconnect ───────────────────────────────────────────────────────────
    
    socket.on("disconnect", async () => {
      console.log(`[WS] Disconnected: ${user.nickname}`);
      
      userSocketMap.delete(userId);
      matchmaking.leaveQueue(userId);
      userStore.setOnline(userId, false);
      broadcastPresence(io, userStore, userId, false);
      
      // Notify active match rooms of disconnection
      const matchIds = socketMatchMap.get(socket.id) || new Set();
      for (const matchId of matchIds) {
        const match = matchManager.getMatch(matchId);
        if (match && match.state === "active") {
          socket.to(matchId).emit("player_disconnected", {
            matchId, userId, nickname: user.nickname, gracePeriodMs: 30000
          });
          
          // 30s grace period for reconnection
          const disconnectTimeout = setTimeout(() => {
            const recheck = matchManager.getMatch(matchId);
            if (recheck && recheck.state === "active" && !userSocketMap.has(userId)) {
              const winner = recheck.getColorOfUser(userId) === "white" ? "black" : "white";
              recheck.finish(winner, "abandonment");
              matchManager.recordHistory(recheck);
              io.to(matchId).emit("game_over", { matchId, winner, reason: "abandonment" });
            }
          }, 30000);
          if (disconnectTimeout.unref) disconnectTimeout.unref();
        }
      }
      
      socketMatchMap.delete(socket.id);
    });
    
    // Reconnection: when user reconnects, re-sync match state
    const openMatches = findActiveMatchesForUser(matchManager, userId);
    if (openMatches.length > 0) {
      for (const match of openMatches) {
        socket.join(match.matchId);
        socketMatchMap.get(socket.id)?.add(match.matchId);
        socket.emit("match_resync", match.toPublicState());
        socket.to(match.matchId).emit("player_reconnected", { userId, nickname: user.nickname });
      }
    }
  });
}

function findActiveMatchesForUser(matchManager, userId) {
  // Walk all matches and find ones where this user is a player
  const results = [];
  for (const [, match] of matchManager._matches) {
    if (match.state === "active") {
      if (match.players.white?.userId === userId || match.players.black?.userId === userId) {
        results.push(match);
      }
    }
  }
  return results;
}

async function broadcastPresence(io, userStore, userId, online) {
  const friends = await userStore.getFriends(userId);
  for (const friend of friends) {
    const friendSocketId = userSocketMap.get(friend.userId);
    if (friendSocketId) {
      io.to(friendSocketId).emit("friend_status", { userId, online });
    }
  }
}

async function updateElo(userStore, match, winner) {
  const K = 32;
  try {
    const whiteUser = await userStore.getById(match.players.white?.userId);
    const blackUser = await userStore.getById(match.players.black?.userId);
    if (!whiteUser || !blackUser) return;
    
    const eW = whiteUser.elo || 1000;
    const eB = blackUser.elo || 1000;
    const expectedW = 1 / (1 + Math.pow(10, (eB - eW) / 400));
    const expectedB = 1 - expectedW;
    
    let scoreW, scoreB;
    if (winner === "white") { scoreW = 1; scoreB = 0; }
    else if (winner === "black") { scoreW = 0; scoreB = 1; }
    else { scoreW = 0.5; scoreB = 0.5; }
    
    await userStore.updateElo(match.players.white.userId, Math.round(eW + K * (scoreW - expectedW)));
    await userStore.updateElo(match.players.black.userId, Math.round(eB + K * (scoreB - expectedB)));
  } catch (e) {
    console.error("ELO update failed:", e);
  }
}

module.exports = { setupSocketHandlers };
