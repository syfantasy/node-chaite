import type { Tool } from '../types/tools.js';
import type { ChaiteContext } from '../types/common.js';
export type MemoryScope = 'group' | 'group_user' | 'private_user';
export interface MemoryRecord {
    id: string;
    scope: MemoryScope;
    groupId?: string | null;
    userId?: string | null;
    targetId: string;
    key: string;
    content: string;
    importance: number;
    updatedAt: number;
}
export interface MemoryFilter {
    scope?: MemoryScope;
    groupId?: string | null;
    userId?: string | null;
    targetId?: string;
    key?: string;
    limit?: number;
    offset?: number;
}
export interface MemoryInput {
    scope: MemoryScope;
    groupId?: string | null;
    userId?: string | null;
    key: string;
    content: string;
    importance?: number;
}
export interface SetMemoryResult {
    success: boolean;
    action: 'inserted' | 'updated' | 'replaced' | 'skipped_low_importance';
    replacedKey?: string;
    message: string;
}
export interface MemoryLimits {
    group: number;
    group_user: number;
    private_user: number;
}
export declare const MEMORY_LIMITS: MemoryLimits;
export interface MemoryExtraUser {
    userId: string;
    name?: string;
    maxItems?: number;
    minImportance?: number;
}
export interface MemoryInjectOptions {
    groupId?: string;
    userId?: string;
    /** 可选：附带注入的其他近期活跃/被提及群友（默认不传，仅注入当前发言者；供未来自主发言或定向提及按需启用） */
    extraUsers?: MemoryExtraUser[];
}
/**
 * 记忆提供者接口（SPI）
 */
export interface MemoryProvider {
    readonly id: string;
    readonly name: string;
    injectContext(context: ChaiteContext, options?: MemoryInjectOptions): Promise<string | undefined>;
    getTools(): Tool[];
    getMemories(filter: MemoryFilter): Promise<MemoryRecord[]>;
    setMemory(input: MemoryInput): Promise<SetMemoryResult>;
    updateImportance(scope: MemoryScope, targetId: string, key: string, newImportance: number): Promise<boolean>;
    updateImportanceById?(id: string, newImportance: number): Promise<boolean>;
    deleteMemory(idOrFilter: string | {
        scope: MemoryScope;
        groupId?: string | null;
        userId?: string | null;
        key: string;
    }): Promise<boolean>;
    listGroups?(): Promise<string[]>;
}
