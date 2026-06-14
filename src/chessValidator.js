/**
 * Chess move validator — wraps chess.js for server-side authoritative validation.
 * All moves must pass through here before being broadcast.
 */

const { Chess } = require("chess.js");

class ChessValidator {
  /**
   * Validate a move against a given FEN position.
   * @returns {{ valid: boolean, fen: string|null, move: object|null, situation: string|null, error: string|null }}
   */
  static validateMove(fenBefore, from, to, promotion = null) {
    try {
      const chess = new Chess(fenBefore);
      
      const moveObj = {
        from: from.toLowerCase(),
        to: to.toLowerCase(),
      };
      if (promotion) {
        moveObj.promotion = promotion.toLowerCase();
      }
      
      const result = chess.move(moveObj);
      if (!result) {
        return { valid: false, fen: null, move: null, situation: null, error: "Illegal move" };
      }
      
      const situation = ChessValidator.classifySituation(chess, result);
      
      return {
        valid: true,
        fen: chess.fen(),
        move: {
          from: result.from,
          to: result.to,
          piece: result.piece,
          captured: result.captured || null,
          promotion: result.promotion || null,
          flags: result.flags,
          san: result.san,
          lan: `${result.from}${result.to}`,
        },
        situation,
        isGameOver: chess.isGameOver(),
        gameOverReason: ChessValidator.getGameOverReason(chess),
        winner: ChessValidator.getWinner(chess, result),
        error: null,
      };
    } catch (e) {
      return { valid: false, fen: null, move: null, situation: null, error: e.message };
    }
  }
  
  /**
   * Classify what happened so the client can pick the right audio line.
   * Returns a situation string matching the dialogues.json keys.
   */
  static classifySituation(chess, move) {
    // After the move, chess.js has already applied it
    if (chess.isCheckmate()) return "checkmate";
    if (move.promotion) return "promotion";
    if (chess.isCheck()) return "check";
    if (move.captured) return "capture";
    
    // Check if this was an attack move (moving toward opponent pieces)
    // We approximate by checking if the piece was "aggressive"
    const flags = move.flags || "";
    if (flags.includes("e")) return "capture"; // en passant
    if (flags.includes("k") || flags.includes("q")) return "casual_move"; // castling
    
    return "casual_move";
  }
  
  static getGameOverReason(chess) {
    if (!chess.isGameOver()) return null;
    if (chess.isCheckmate()) return "checkmate";
    if (chess.isStalemate()) return "stalemate";
    if (chess.isThreefoldRepetition()) return "threefold_repetition";
    if (chess.isInsufficientMaterial()) return "insufficient_material";
    if (chess.isDraw()) return "fifty_move_rule";
    return "unknown";
  }
  
  static getWinner(chess, move) {
    if (!chess.isGameOver()) return null;
    if (chess.isCheckmate()) {
      // The player who just moved wins
      return move.color === "w" ? "white" : "black";
    }
    return "draw";
  }
  
  /**
   * Get all legal moves from a position (for bot use only — never expose to opponent).
   */
  static getLegalMoves(fen) {
    try {
      const chess = new Chess(fen);
      return chess.moves({ verbose: true });
    } catch {
      return [];
    }
  }
  
  /**
   * Check if a FEN is valid.
   */
  static isValidFen(fen) {
    try {
      new Chess(fen);
      return true;
    } catch {
      return false;
    }
  }
  
  /**
   * Get whose turn it is from a FEN.
   */
  static getTurn(fen) {
    try {
      const chess = new Chess(fen);
      return chess.turn() === "w" ? "white" : "black";
    } catch {
      return null;
    }
  }
  
  /**
   * Check if the current position needs promotion (pawn on last rank).
   */
  static needsPromotion(fen, from, to) {
    try {
      const chess = new Chess(fen);
      const piece = chess.get(from);
      if (!piece || piece.type !== "p") return false;
      const toRank = parseInt(to[1]);
      return (piece.color === "w" && toRank === 8) || (piece.color === "b" && toRank === 1);
    } catch {
      return false;
    }
  }
}

module.exports = { ChessValidator };
