import { AppDataSource } from "../data-source";
import { Game } from "../entities/Game";
import { generateSignSecret } from "./leaderboard";

export async function ensureGameSignSecret(game: Game): Promise<string> {
    if (!game.signSecret) {
        game.signSecret = generateSignSecret();
        game.updatedAt = new Date();
        await AppDataSource.getRepository(Game).save(game);
    }
    return game.signSecret;
}

export async function backfillGameSignSecrets() {
    const gameRepo = AppDataSource.getRepository(Game);
    const games = await gameRepo.find();
    for (const game of games) {
        if (!game.signSecret) {
            await ensureGameSignSecret(game);
        }
    }
}
