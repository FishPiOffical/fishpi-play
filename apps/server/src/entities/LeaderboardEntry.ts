export class LeaderboardEntry {
    id!: any;
    gameKey!: string;
    board!: string;
    userId!: string;
    score!: number;
    metadata!: string | null;
    achievedAt!: Date;
    updatedAt!: Date;
}
