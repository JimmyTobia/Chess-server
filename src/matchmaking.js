/**
 * ELO-based matchmaking queue.
 * Matches players within ±200 ELO. After 15s, widens to ±400. After 30s, any ELO.
 */

class Matchmaking {
  constructor(matchManager) {
    this.matchManager = matchManager;
    this._queue = []; // { userId, socketId, nickname, elo, timerOption, isRanked, joinedAt }
    this._interval = setInterval(() => this._tick(), 2000);
    if (this._interval.unref) this._interval.unref();
  }
  
  joinQueue(userId, socketId, nickname, elo, timerOption, isRanked) {
    // Remove existing queue entry for this user
    this.leaveQueue(userId);
    
    const entry = { userId, socketId, nickname, elo: elo || 1000, timerOption, isRanked, joinedAt: Date.now() };
    this._queue.push(entry);
    
    // Try immediate match
    const result = this._tryMatch(entry);
    if (result) return result;
    
    return { matched: false, position: this._queue.length };
  }
  
  leaveQueue(userId) {
    const idx = this._queue.findIndex(e => e.userId === userId);
    if (idx !== -1) this._queue.splice(idx, 1);
  }
  
  queueSize() { return this._queue.length; }
  
  _tick() {
    // Periodic sweep for waiting players
    for (let i = 0; i < this._queue.length; i++) {
      const result = this._tryMatch(this._queue[i]);
      if (result) {
        // Emit via io if we had access — in practice, the tick is just for future
        // The main match notification happens in the joinQueue path
      }
    }
  }
  
  _tryMatch(entry) {
    const waitMs = Date.now() - entry.joinedAt;
    let eloRange;
    if (waitMs < 15000) eloRange = 200;
    else if (waitMs < 30000) eloRange = 400;
    else eloRange = Infinity;
    
    for (let i = 0; i < this._queue.length; i++) {
      const candidate = this._queue[i];
      if (candidate.userId === entry.userId) continue;
      if (candidate.timerOption !== entry.timerOption) continue;
      if (candidate.isRanked !== entry.isRanked) continue;
      if (Math.abs(candidate.elo - entry.elo) > eloRange) continue;
      
      // Match found
      this._queue = this._queue.filter(e => e.userId !== entry.userId && e.userId !== candidate.userId);
      
      const match = this.matchManager.createMatch({
        hostId: entry.userId,
        mode: "public",
        timerOption: entry.timerOption,
        isRanked: entry.isRanked,
      });
      
      // Randomly assign colors
      const [p1, p2] = Math.random() < 0.5 ? [entry, candidate] : [candidate, entry];
      match.assignPlayers(
        { userId: p1.userId, socketId: p1.socketId, nickname: p1.nickname },
        { userId: p2.userId, socketId: p2.socketId, nickname: p2.nickname }
      );
      
      return {
        matched: true,
        match,
        whitePlayer: match.players.white,
        blackPlayer: match.players.black,
        opponentSocketId: candidate.socketId,
      };
    }
    
    return null;
  }
}

module.exports = { Matchmaking };
