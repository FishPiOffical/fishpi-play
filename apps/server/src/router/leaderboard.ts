import { Router } from "express";
import { AppDataSource, isMongo } from "../data-source";
import { Game } from "../entities/Game";
import { User } from "../entities/User";
import { Leaderboard } from "../entities/Leaderboard";
import { LeaderboardEntry } from "../entities/LeaderboardEntry";
import { authenticate } from "../middleware/auth";
import { domainCheck } from "../middleware/domainCheck";
import { ensureGameSignSecret } from "../utils/game";
import {
    DEFAULT_BOARD,
    GLOBAL_SCORE_LIMIT,
    SIGNATURE_MAX_AGE_MS,
    NONCE_REGEX,
    METADATA_MAX_BYTES,
    SUBMIT_RATE_LIMIT,
    canonicalSubmitPayload,
    verifySignature,
    validateBoardName,
    parseLeaderboardPaging,
    normalizeMetadata,
    parseStoredMetadata,
    hitSubmitRateLimit,
    consumeNonce,
} from "../utils/leaderboard";
import { In } from "typeorm";

const router = Router();

router.use(authenticate);
router.use(domainCheck);

async function getActiveGame(req: any, res: any): Promise<Game | null> {
    const gameKey = req.user.gameKey;
    if (!gameKey) {
        res.status(403).error("Game key missing in token");
        return null;
    }
    const gameRepo = AppDataSource.getRepository(Game);
    const game = await gameRepo.findOneBy({ key: gameKey });
    if (!game) {
        res.status(404).error("Game not found");
        return null;
    }
    if (game.status !== "approved") {
        res.status(403).error("Game not available");
        return null;
    }
    await ensureGameSignSecret(game);
    return game;
}

async function countBetterEntries(
    gameKey: string,
    board: string,
    score: number,
    achievedAt: Date,
    userId: string
): Promise<number> {
    const entryRepo = AppDataSource.getRepository(LeaderboardEntry);
    if (isMongo) {
        return await entryRepo.count({
            where: {
                gameKey,
                board,
                $or: [
                    { score: { $gt: score } },
                    { score, achievedAt: { $lt: achievedAt } },
                    { score, achievedAt, userId: { $lt: userId } },
                ],
            } as any,
        });
    }
    return await entryRepo
        .createQueryBuilder("e")
        .where("e.gameKey = :gameKey", { gameKey })
        .andWhere("e.board = :board", { board })
        .andWhere(
            "(e.score > :score OR (e.score = :score AND e.achievedAt < :achievedAt) OR (e.score = :score AND e.achievedAt = :achievedAt AND e.userId < :userId))",
            { score, achievedAt, userId }
        )
        .getCount();
}

router.post("/submit", async (req: any, res) => {
    const { board: rawBoard, score, metadata, timestamp, nonce, signature } = req.body || {};
    const board = rawBoard === undefined || rawBoard === null ? DEFAULT_BOARD : rawBoard;

    const game = await getActiveGame(req, res);
    if (!game) return;

    if (!validateBoardName(board)) {
        return res.status(400).error("Invalid board name");
    }
    if (typeof score !== "number" || !Number.isFinite(score) || Math.abs(score) > GLOBAL_SCORE_LIMIT) {
        return res.status(400).error("Invalid score");
    }
    if (game.minScore !== null && game.minScore !== undefined && score < Number(game.minScore)) {
        return res.status(400).error("Score below minimum limit");
    }
    if (game.maxScore !== null && game.maxScore !== undefined && score > Number(game.maxScore)) {
        return res.status(400).error("Score exceeds maximum limit");
    }

    const normalized = normalizeMetadata(metadata);
    if (normalized.bytes > METADATA_MAX_BYTES) {
        return res.status(400).error("Metadata exceeds 256 bytes limit");
    }
    if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) {
        return res.status(400).error("Invalid timestamp");
    }
    if (Math.abs(Date.now() - timestamp) > SIGNATURE_MAX_AGE_MS) {
        return res.status(400).error("Signature expired");
    }
    if (typeof nonce !== "string" || !NONCE_REGEX.test(nonce)) {
        return res.status(400).error("Invalid nonce");
    }
    if (typeof signature !== "string" || !signature) {
        return res.status(400).error("Missing signature");
    }

    const canonical = canonicalSubmitPayload({
        gameKey: req.user.gameKey,
        board,
        score,
        metadata: normalized.canonical,
        timestamp,
        nonce,
    });
    if (!verifySignature(game.signSecret, canonical, signature)) {
        return res.status(400).error("Invalid signature");
    }

    if (!consumeNonce(`${req.user.gameKey}:${nonce}`)) {
        return res.status(400).error("Nonce already used");
    }

    if (hitSubmitRateLimit(`${req.user.gameKey}:${req.user.userId}`)) {
        return res.status(429).error(`Rate limit exceeded: max ${SUBMIT_RATE_LIMIT} submissions per minute`);
    }

    const leaderboardRepo = AppDataSource.getRepository(Leaderboard);
    let boardMeta = await leaderboardRepo.findOneBy({ gameKey: req.user.gameKey, board });
    if (boardMeta?.hidden) {
        return res.status(403).error("Leaderboard is hidden");
    }
    if (!boardMeta) {
        const now = new Date();
        boardMeta = leaderboardRepo.create({
            gameKey: req.user.gameKey,
            board,
            hidden: false,
            createdAt: now,
            updatedAt: now,
        });
        await leaderboardRepo.save(boardMeta);
    }

    const entryRepo = AppDataSource.getRepository(LeaderboardEntry);
    let entry = await entryRepo.findOneBy({
        gameKey: req.user.gameKey,
        board,
        userId: req.user.userId,
    });
    let updated = false;
    const now = new Date();
    if (!entry) {
        entry = entryRepo.create({
            gameKey: req.user.gameKey,
            board,
            userId: req.user.userId,
            score,
            metadata: normalized.stored,
            achievedAt: now,
            updatedAt: now,
        });
        updated = true;
    } else if (score > Number(entry.score)) {
        entry.score = score;
        entry.metadata = normalized.stored;
        entry.achievedAt = now;
        entry.updatedAt = now;
        updated = true;
    }

    if (updated) {
        await entryRepo.save(entry);
    }

    res.json({
        score: Number(entry.score),
        metadata: parseStoredMetadata(entry.metadata),
        achievedAt: entry.achievedAt,
        updated,
    });
});

router.get("/", async (req: any, res) => {
    const rawBoard = req.query.board;
    const board = rawBoard === undefined || rawBoard === null || rawBoard === "" ? DEFAULT_BOARD : rawBoard;

    const game = await getActiveGame(req, res);
    if (!game) return;

    if (!validateBoardName(board)) {
        return res.status(400).error("Invalid board name");
    }

    const paging = parseLeaderboardPaging(req.query);
    if (!paging) {
        return res.status(400).error("Invalid pagination parameters");
    }
    const { page, pageSize } = paging;

    const leaderboardRepo = AppDataSource.getRepository(Leaderboard);
    const boardMeta = await leaderboardRepo.findOneBy({ gameKey: req.user.gameKey, board });
    if (boardMeta?.hidden) {
        return res.status(403).error("Leaderboard is hidden");
    }

    const entryRepo = AppDataSource.getRepository(LeaderboardEntry);
    const [entries, total] = await entryRepo.findAndCount({
        where: { gameKey: req.user.gameKey, board },
        order: { score: "DESC", achievedAt: "ASC", userId: "ASC" },
        skip: (page - 1) * pageSize,
        take: pageSize,
    });

    const userIds = entries.map(e => e.userId);
    const userRepo = AppDataSource.getRepository(User);
    const users = userIds.length > 0
        ? await userRepo.find({
            where: {
                userId: isMongo ? ({ $in: userIds } as any) : In(userIds),
            },
        })
        : [];
    const userMap = new Map(users.map(u => [u.userId, u]));

    const items = entries.map((entry, index) => {
        const user = userMap.get(entry.userId);
        return {
            rank: (page - 1) * pageSize + index + 1,
            userId: entry.userId,
            nickname: user?.nickname || "",
            avatar: user?.avatar || "",
            score: Number(entry.score),
            metadata: parseStoredMetadata(entry.metadata),
            achievedAt: entry.achievedAt,
        };
    });

    let myRank: number | null = null;
    if (isMongo) {
        // Mongo 下通过完整排序结果定位当前玩家名次，保证与列表排序一致
        const allEntries = await entryRepo.find({
            where: { gameKey: req.user.gameKey, board },
            order: { score: "DESC", achievedAt: "ASC", userId: "ASC" },
        });
        const index = allEntries.findIndex(e => e.userId === req.user.userId);
        myRank = index >= 0 ? index + 1 : null;
    } else {
        const myEntry = await entryRepo.findOneBy({
            gameKey: req.user.gameKey,
            board,
            userId: req.user.userId,
        });
        if (myEntry) {
            const better = await countBetterEntries(
                req.user.gameKey,
                board,
                Number(myEntry.score),
                new Date(myEntry.achievedAt),
                myEntry.userId
            );
            myRank = better + 1;
        }
    }

    res.json({
        board,
        total,
        page,
        pageSize,
        items,
        myRank,
    });
});

export default router;
