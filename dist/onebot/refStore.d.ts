export type RefType = 'voice' | 'forward' | 'image' | 'video' | 'file';
export interface BaseRefData {
    id: string;
    ref: string;
    type: RefType;
    createdAt: number;
    groupId?: number | string;
    senderId?: number | string;
    messageId?: number | string;
}
export interface VoiceRefData extends BaseRefData {
    type: 'voice';
    file?: string;
    url?: string;
    duration?: number;
}
export interface ForwardRefData extends BaseRefData {
    type: 'forward';
    forwardId: string;
    /** Private conversation owner, independent of the forwarded node's author. */
    peerId?: string | number;
    summary?: string;
    messagesCount?: number;
    previewMessages?: Array<{
        senderName: string;
        time?: string;
        text: string;
    }>;
}
export interface ImageRefData extends BaseRefData {
    type: 'image';
    url?: string;
    file?: string;
    base64?: string;
    mimeType?: string;
}
export interface VideoRefData extends BaseRefData {
    type: 'video';
    file?: string;
    url?: string;
    name?: string;
    ext?: string;
    fileSize?: number;
}
export interface FileRefData extends BaseRefData {
    type: 'file';
    file?: string;
    fileId?: string;
    url?: string;
    name?: string;
    ext?: string;
    fileSize?: number;
}
export type RefData = VoiceRefData | ForwardRefData | ImageRefData | VideoRefData | FileRefData | BaseRefData;
export declare function fetchRawImageBuffer(target: string): Promise<{
    buffer: Buffer;
    mime: string;
} | null>;
declare class MediaRefStore {
    private store;
    private pinnedRefs;
    private maxItems;
    private maxCacheBytes;
    private maxTmpDirBytes;
    private spillBase64Threshold;
    private ttlMs;
    private lastTtlSweepAt;
    private lastTmpSweepAt;
    private getMediaTmpDir;
    private isInlineBase64;
    private spillBase64ToTempFile;
    private removeTmpFileIfOwned;
    private cleanupTempMediaDir;
    /**
     * 锁定特定 ref，阻止因 TTL 或容量清理被淘汰（字在图在，与会话流水生命周期同生共死）
     */
    pin(ref: string): void;
    /**
     * 解除特定 ref 锁定（当所属消息被群聊滑动窗口淘汰时调用）
     */
    unpin(ref: string): void;
    isPinned(ref: string): boolean;
    /**
     * 从消息文本中解析所有 ref 锚点标记
     */
    extractRefsFromText(text: string): string[];
    private generateShortId;
    saveVoice(data: Omit<VoiceRefData, 'id' | 'ref' | 'type' | 'createdAt'>): string;
    saveForward(data: Omit<ForwardRefData, 'id' | 'ref' | 'type' | 'createdAt'>): string;
    saveImage(data: Omit<ImageRefData, 'id' | 'ref' | 'type' | 'createdAt'> | Buffer, fallbackMime?: string): string;
    saveVideo(data: Omit<VideoRefData, 'id' | 'ref' | 'type' | 'createdAt'>): string;
    saveFile(data: Omit<FileRefData, 'id' | 'ref' | 'type' | 'createdAt'>): string;
    /**
     * Resolve media (video, file, voice, forward, etc.) downloadable URL, local path, or forward payload
     */
    resolveMedia(ref: string, onebotClient?: any, options?: {
        preferRaw?: boolean;
    }): Promise<{
        url?: string;
        file?: string;
        rawFile?: string;
        name?: string;
        ext?: string;
        forwardId?: string;
        messages?: any[];
    } | null>;
    get(ref: string): RefData | undefined;
    /**
     * Resolve an image ref to base64 data and mimeType, caching results in memory
     */
    resolveImage(ref: string, onebotClient?: any, options?: {
        raw?: boolean;
        compress?: boolean;
        maxDimension?: number;
        quality?: number;
    }): Promise<{
        base64: string;
        mimeType: string;
    } | null>;
    /**
     * 限制内存中缓存的 base64 总字节数（覆盖图片、视频、语音、文件全类型）：
     * 1) 优先回收可重新拉取图片的 base64/rawBase64；
     * 2) 若仍超限，把大体积内联 base64:// 媒体落盘到 data/.media_tmp 释放 V8 堆内存；
     * 3) 极端情况下淘汰最老的未锁定条目缓存，防止低内存设备 OOM。
     */
    private enforceCacheByteBudget;
    private cleanup;
}
export declare const mediaRefStore: MediaRefStore;
export {};
