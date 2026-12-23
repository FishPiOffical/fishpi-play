import { Router } from "express";
import { AppDataSource, isMongo } from "../data-source";
import { GameUser } from "../entities/GameUser";
import { Archive } from "../entities/Archive";
import { Game } from "../entities/Game";
import { User } from "../entities/User";
import { Leaderboard } from "../entities/Leaderboard";
import { LeaderboardEntry } from "../entities/LeaderboardEntry";
import { clients } from "../index";
import { authenticate } from "../middleware/auth";
import { In, Not } from "typeorm";
import { ensureGameSignSecret } from "../utils/game";
import {
    GLOBAL_SCORE_LIMIT,
    generateSignSecret,
    validateBoardName,
    parseLeaderboardPaging,
    parseStoredMetadata,
} from "../utils/leaderboard";

const router = Router();
router.use(authenticate);

router.use("/:gameKey", async (req: any, res, next) => {
    const { gameKey } = req.params;
    const gameRepo = AppDataSource.getRepository(Game);
    const game = await gameRepo.findOneBy({ key: gameKey });
    
    if (!game) {
        return res.status(404).error("Game not found" );
    }

    // 检查当前用户是否有权限访问该游戏的路由
    if (req.user.username !== game.createBy && !req.user.isAdmin) {
        return res.status(403).error("Forbidden" );
    }

    await ensureGameSignSecret(game);
    req.game = game; // 将游戏信息附加到请求对象上，供后续路由使用

    next();
});

// 获取游戏用户列表（包含在线状态、属性、存档）
router.get("/:gameKey/users", async (req: any, res) => {
    const { gameKey } = req.params;
    const gameUserRepo = AppDataSource.getRepository(GameUser);
    const userRepo = AppDataSource.getRepository(User);
    const archiveRepo = AppDataSource.getRepository(Archive);

    const users = await gameUserRepo.find({ where: { gameKey } });
    const userIds = users.map(u => u.userId);
    const userDetails = userIds.length > 0 
        ? await userRepo.find({
            where: {
                userId: isMongo ? ({ $in: userIds } as any) : In(userIds)
            }
        })
        : [];
    
    // 聚合在线状态和存档信息
    const results = await Promise.all(users.map(async (user) => {
        const onlineDevices = Array.from(clients.entries())
            .filter(([id, info]) => info.gameKey === gameKey && info.userId === user.userId)
            .map(([id, info]) => ({
                clientId: id,
                attributes: info.attributes
            }));

        const lastArchive = await archiveRepo.findOne({
            where: { gameKey, userId: user.userId },
            order: { updatedAt: "DESC" }
        });

        return {
            userId: user.userId,
            ...userDetails.find(u => u.userId === user.userId),
            attributes: user.attributes,
            lastLoginAt: user.lastLoginAt,
            isOnline: onlineDevices.length > 0,
            onlineDevices,
            latestArchive: lastArchive ? {
                id: lastArchive.id,
                updatedAt: lastArchive.updatedAt,
                contentLength: lastArchive.content.length
            } : null
        };
    }));

    res.json(results);
});

// 设置游戏配置 (回调路径、域名白名单、分数范围)
router.post("/:gameKey/config", async (req: any, res) => {
    const { loginCallbackPath, domainWhitelist, name, minScore, maxScore } = req.body;
    
    const gameRepo = AppDataSource.getRepository(Game);
    const game = req.game; // 从中间件获取游戏信息

    const parseScoreLimit = (value: any): number | null | undefined | "invalid" => {
        if (value === undefined) return undefined;
        if (value === null || value === "") return null;
        if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > GLOBAL_SCORE_LIMIT) {
            return "invalid";
        }
        return value;
    };

    const nextMin = parseScoreLimit(minScore);
    const nextMax = parseScoreLimit(maxScore);
    if (nextMin === "invalid" || nextMax === "invalid") {
        return res.status(400).error("Invalid score limit");
    }
    const finalMin = nextMin === undefined ? game.minScore : nextMin;
    const finalMax = nextMax === undefined ? game.maxScore : nextMax;
    if (finalMin !== null && finalMin !== undefined && finalMax !== null && finalMax !== undefined && finalMin > finalMax) {
        return res.status(400).error("minScore cannot be greater than maxScore");
    }

    if (loginCallbackPath !== undefined) {
        game.loginCallbackPath = loginCallbackPath;
    }
    
    if (domainWhitelist !== undefined) {
        game.domainWhitelist = domainWhitelist;
    }
    if (name !== undefined && game.status !== 'approved') {
        game.name = name;
    }
    if (nextMin !== undefined) {
        game.minScore = nextMin;
    }
    if (nextMax !== undefined) {
        game.maxScore = nextMax;
    }

    game.updatedAt = new Date();
    await gameRepo.save(game);
    res.json(game);
});

// 重置游戏签名密钥
router.post("/:gameKey/sign-secret/reset", async (req: any, res) => {
    const gameRepo = AppDataSource.getRepository(Game);
    const game = req.game;
    game.signSecret = generateSignSecret();
    game.updatedAt = new Date();
    await gameRepo.save(game);
    res.json({ signSecret: game.signSecret });
});

// 获取游戏排行榜列表
router.get("/:gameKey/leaderboards", async (req: any, res) => {
    const { gameKey } = req.params;
    const leaderboardRepo = AppDataSource.getRepository(Leaderboard);
    const entryRepo = AppDataSource.getRepository(LeaderboardEntry);
    const boards = await leaderboardRepo.find({ where: { gameKey } });
    const results = await Promise.all(boards.map(async board => {
        const [, total] = await entryRepo.findAndCount({ where: { gameKey, board: board.board } });
        return {
            board: board.board,
            hidden: !!board.hidden,
            total,
            createdAt: board.createdAt,
            updatedAt: board.updatedAt,
        };
    }));
    results.sort((a, b) => a.board.localeCompare(b.board));
    res.json(results);
});

// 获取某个排行榜的条目
router.get("/:gameKey/leaderboards/:board/entries", async (req: any, res) => {
    const { gameKey, board } = req.params;
    if (!validateBoardName(board)) {
        return res.status(400).error("Invalid board name");
    }
    const paging = parseLeaderboardPaging(req.query);
    if (!paging) {
        return res.status(400).error("Invalid pagination parameters");
    }
    const { page, pageSize } = paging;
    const entryRepo = AppDataSource.getRepository(LeaderboardEntry);
    const [entries, total] = await entryRepo.findAndCount({
        where: { gameKey, board },
        order: { score: "DESC", achievedAt: "ASC", userId: "ASC" },
        skip: (page - 1) * pageSize,
        take: pageSize,
    });
    const userIds = entries.map(e => e.userId);
    const userRepo = AppDataSource.getRepository(User);
    const users = userIds.length > 0
        ? await userRepo.find({
            where: { userId: isMongo ? ({ $in: userIds } as any) : In(userIds) },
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
    res.json({ board, total, page, pageSize, items });
});

// 清空排行榜条目（保持隐藏状态不变）
router.post("/:gameKey/leaderboards/:board/clear", async (req: any, res) => {
    const { gameKey, board } = req.params;
    if (!validateBoardName(board)) {
        return res.status(400).error("Invalid board name");
    }
    const entryRepo = AppDataSource.getRepository(LeaderboardEntry);
    const result = await entryRepo.delete({ gameKey, board });
    res.json({ cleared: true, affected: result.affected ?? 0 });
});

// 隐藏/恢复排行榜
router.post("/:gameKey/leaderboards/:board/visibility", async (req: any, res) => {
    const { gameKey, board } = req.params;
    const { hidden } = req.body;
    if (!validateBoardName(board)) {
        return res.status(400).error("Invalid board name");
    }
    if (typeof hidden !== "boolean") {
        return res.status(400).error("hidden must be boolean");
    }
    const leaderboardRepo = AppDataSource.getRepository(Leaderboard);
    let meta = await leaderboardRepo.findOneBy({ gameKey, board });
    const now = new Date();
    if (!meta) {
        meta = leaderboardRepo.create({
            gameKey,
            board,
            hidden,
            createdAt: now,
            updatedAt: now,
        });
    } else {
        meta.hidden = hidden;
        meta.updatedAt = now;
    }
    await leaderboardRepo.save(meta);
    res.json({ board: meta.board, hidden: !!meta.hidden, updatedAt: meta.updatedAt });
});

// 重新提交游戏申请（修改后将状态改为 pending）
router.post("/:gameKey/resubmit", async (req: any, res) => {
    const { loginCallbackPath, domainWhitelist, name, description, key: newKey } = req.body;
    const gameRepo = AppDataSource.getRepository(Game);
    const game = req.game;

    // If updating key, ensure it doesn't collide with an existing active game
    if (newKey !== undefined && newKey !== game.key) {
        const conflict = await gameRepo.findOne({
            where: isMongo ? {
                key: newKey,
                status: { $nin: ['rejected', 'decommissioned'] } as any
            } : {
                key: newKey,
                status: Not(In(['rejected', 'decommissioned']))
            }
        });
        if (conflict) {
            return res.status(400).error('Game key already exists');
        }
        game.key = newKey;
    }

    if (name !== undefined) game.name = name;
    if (description !== undefined) game.description = description;
    if (loginCallbackPath !== undefined) game.loginCallbackPath = loginCallbackPath;
    if (domainWhitelist !== undefined) game.domainWhitelist = domainWhitelist;

    game.status = 'pending';
    game.decommissionReason = undefined;
    game.updatedAt = new Date();

    await gameRepo.save(game);
    res.json(game);
});

// 获取特定用户的完整存档内容
router.get("/:gameKey/users/:userId/archive", async (req: any, res) => {
    const { gameKey, userId } = req.params;
    const archiveRepo = AppDataSource.getRepository(Archive);
    
    const archive = await archiveRepo.findOne({
        where: { gameKey, userId },
        order: { updatedAt: "DESC" }
    });
    
    if (!archive) {
        return res.status(404).error("Archive not found" );
    }
    
    res.json(archive);
});

export default router;
