export interface ForwardMeta {
    groupId?: number | string;
    peerId?: number | string;
    messageId?: number | string;
    senderId?: number | string;
}
export declare function parseCqMessageToSegments(content: string): Array<{
    type: string;
    data: Record<string, any>;
}>;
export declare function extractForwardIdFromRaw(raw: any): string | null;
/**
 * 解析合并转发消息中的单条消息节点，将文本及多媒体（图片、视频、文件、语音、嵌套转发、卡片）提取并生成对应 ref
 */
export declare function parseForwardNodeToText(node: any, meta?: ForwardMeta, window?: {
    offset: number;
    length: number;
}): {
    senderName: string;
    text: string;
    imageRefs: string[];
    mediaRefs: string[];
};
export declare function fetchForwardNodes(client: any, id: string): Promise<any[] | undefined>;
export declare function forwardChunk(text: string, length: number): string;
type Preview = {
    text: string;
    refs: string[];
};
/** Reuse a single preview for recording and converting the same incoming event. */
export declare function resolveForwardMessage(id: unknown, client: any, meta: ForwardMeta, event?: object): Promise<Preview>;
export {};
