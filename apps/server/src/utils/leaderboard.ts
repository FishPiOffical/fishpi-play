import crypto from "crypto";

export const DEFAULT_BOARD = "default";
export const GLOBAL_SCORE_LIMIT = 1e12;
export const BOARD_NAME_REGEX = /^[a-zA-Z0-9_-]{1,32}$/;
export const NONCE_REGEX = /^[a-zA-Z0-9_-]{8,128}$/;
export const METADATA_MAX_BYTES = 256;
export const SIGNATURE_MAX_AGE_MS = 60 * 1000;
export const NONCE_TTL_MS = 2 * 60 * 1000;
export const SUBMIT_RATE_LIMIT = 30;
export const SUBMIT_RATE_WINDOW_MS = 60 * 1000;
export const PAGE_SIZE_DEFAULT = 20;
export const PAGE_SIZE_MAX = 100;

export interface CanonicalSubmitPayload {
    gameKey: string;
    board: string;
    score: number;
    metadata: any;
    timestamp: number;
    nonce: string;
}

export function canonicalSubmitPayload(payload: CanonicalSubmitPayload): string {
    return JSON.stringify([
        payload.gameKey,
        payload.board,
        payload.score,
        payload.metadata === undefined ? null : payload.metadata,
        payload.timestamp,
        payload.nonce,
    ]);
}

export function signCanonical(secret: string, canonical: string): string {
    return crypto.createHmac("sha256", secret).update(canonical).digest("hex");
}

export function verifySignature(secret: string, canonical: string, signature: string): boolean {
    if (typeof signature !== "string" || !/^[a-fA-F0-9]{64}$/.test(signature)) {
        return false;
    }
    const expected = Buffer.from(signCanonical(secret, canonical), "hex");
    const actual = Buffer.from(signature, "hex");
    if (expected.length !== actual.length) return false;
    return crypto.timingSafeEqual(expected, actual);
}

export function generateSignSecret(): string {
    return crypto.randomBytes(32).toString("hex");
}

export function validateBoardName(board: any): board is string {
    return typeof board === "string" && BOARD_NAME_REGEX.test(board);
}

export function parseLeaderboardPaging(query: any): { page: number; pageSize: number } | null {
    const parsePositiveInt = (value: any): number | null => {
        if (value === undefined) return null;
        if (typeof value !== "string" || !/^\d+$/.test(value)) return NaN as any;
        const num = Number(value);
        return Number.isSafeInteger(num) && num > 0 ? num : NaN as any;
    };

    const parsedPage = parsePositiveInt(query.page);
    const parsedPageSize = parsePositiveInt(query.pageSize);

    if (parsedPage !== null && Number.isNaN(parsedPage)) return null;
    if (parsedPageSize !== null && Number.isNaN(parsedPageSize)) return null;

    const page = parsedPage ?? 1;
    const pageSize = parsedPageSize ?? PAGE_SIZE_DEFAULT;

    if (page < 1 || pageSize < 1 || pageSize > PAGE_SIZE_MAX) return null;
    return { page, pageSize };
}

export function normalizeMetadata(metadata: any): { canonical: any; stored: string | null; bytes: number } {
    if (metadata === undefined || metadata === null) {
        return { canonical: null, stored: null, bytes: 0 };
    }
    let serialized: string;
    try {
        serialized = JSON.stringify(metadata);
    } catch (e) {
        return { canonical: metadata, stored: null, bytes: Number.POSITIVE_INFINITY };
    }
    if (serialized === undefined) {
        return { canonical: null, stored: null, bytes: 0 };
    }
    return {
        canonical: metadata,
        stored: serialized,
        bytes: Buffer.byteLength(serialized),
    };
}

export function parseStoredMetadata(stored: string | null): any {
    if (stored === null || stored === undefined) return null;
    try {
        return JSON.parse(stored);
    } catch (e) {
        return null;
    }
}

// 进程内滑动窗口限流（仅用于玩家提交接口）
const submitTimes = new Map<string, number[]>();

export function hitSubmitRateLimit(key: string, now: number = Date.now()): boolean {
    const times = (submitTimes.get(key) || []).filter(t => now - t < SUBMIT_RATE_WINDOW_MS);
    if (times.length >= SUBMIT_RATE_LIMIT) {
        submitTimes.set(key, times);
        return true;
    }
    times.push(now);
    submitTimes.set(key, times);
    return false;
}

// 进程内一次性 nonce 记录，防止已签名请求被重放
const usedNonces = new Map<string, number>();

export function consumeNonce(key: string, now: number = Date.now()): boolean {
    for (const [k, expiresAt] of usedNonces.entries()) {
        if (expiresAt <= now) usedNonces.delete(k);
    }
    const existingExpiry = usedNonces.get(key);
    if (existingExpiry && existingExpiry > now) {
        return false;
    }
    usedNonces.set(key, now + NONCE_TTL_MS);
    return true;
}
