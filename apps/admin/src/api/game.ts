import http from '../utils/http';

export interface Game {
    id: string;
    name: string;
    key: string;
    description?: string;
    loginCallbackPath: string;
    domainWhitelist: string[];
    status: 'pending' | 'approved' | 'rejected' | 'decommissioned';
    decommissionReason?: string;
    signSecret?: string;
    minScore?: number | null;
    maxScore?: number | null;
}

export interface LeaderboardBoard {
    board: string;
    hidden: boolean;
    total: number;
    createdAt?: string;
    updatedAt?: string;
}

export interface LeaderboardEntry {
    rank: number;
    userId: string;
    nickname: string;
    avatar: string;
    score: number;
    metadata: any;
    achievedAt: string;
}

export interface LeaderboardEntriesResult {
    board: string;
    total: number;
    page: number;
    pageSize: number;
    items: LeaderboardEntry[];
}

export interface RegisterGameParams {
    name: string;
    key: string;
    description?: string;
    loginCallbackPath: string;
    domainWhitelist: string[];
}

export const registerGame = (params: RegisterGameParams) => {
    return http.post<Game>('/games/register', params);
};

export interface GetGamesParams {
    searchValue?: string;
    status?: string;
}

export const getGames = (params?: GetGamesParams) => {
    return http.get<Game[]>('/games', { params });
};

export const getGameUsers = (gameKey: string) => {
    return http.get<any[]>(`/management/${gameKey}/users`);
};

export const updateGameConfig = (gameKey: string, config: {
    loginCallbackPath: string;
    domainWhitelist: string[];
    minScore?: number | null;
    maxScore?: number | null;
}) => {
    return http.post(`/management/${gameKey}/config`, config);
};

export const resetGameSignSecret = (gameKey: string) => {
    return http.post<{ signSecret: string }>(`/management/${gameKey}/sign-secret/reset`);
};

export const getLeaderboards = (gameKey: string) => {
    return http.get<LeaderboardBoard[]>(`/management/${gameKey}/leaderboards`);
};

export const getLeaderboardEntries = (gameKey: string, board: string, params?: { page?: number; pageSize?: number }) => {
    return http.get<LeaderboardEntriesResult>(`/management/${gameKey}/leaderboards/${board}/entries`, { params });
};

export const clearLeaderboard = (gameKey: string, board: string) => {
    return http.post(`/management/${gameKey}/leaderboards/${board}/clear`);
};

export const setLeaderboardVisibility = (gameKey: string, board: string, hidden: boolean) => {
    return http.post(`/management/${gameKey}/leaderboards/${board}/visibility`, { hidden });
};

export const resubmitGame = (gameKey: string, params: { key?: string, loginCallbackPath?: string, domainWhitelist?: string[], name?: string, description?: string }) => {
    return http.post(`/management/${gameKey}/resubmit`, params);
};

export const getGameUserArchive = (gameKey: string, userId: string) => {
    return http.get<any>(`/management/${gameKey}/users/${userId}/archive`);
};

export const approveGame = (gameId: string) => {
    return http.post(`/admin/games/${gameId}/approve`);
};

export const decommissionGame = (gameId: string, reason: string) => {
    return http.post(`/admin/games/${gameId}/decommission`, { reason });
};

export const rejectGame = (gameId: string, reason: string) => {
    return http.post(`/admin/games/${gameId}/reject`, { reason });
};
