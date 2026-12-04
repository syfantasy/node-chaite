import { AbstractShareable } from './cloud.js';
import { AssistantMessage, UserMessage } from './models.js';
import { ChaiteContext } from './common.js';
export declare class ProcessorDTO extends AbstractShareable<ProcessorDTO> {
    constructor(params: Partial<ProcessorDTO>);
    type: 'pre' | 'post';
    fromString(str: string): ProcessorDTO;
    toFormatedString(_verbose?: boolean): string;
}
export interface Processor {
    type: 'pre' | 'post';
    name: string;
    configSchema?: Record<string, any>;
    config?: Record<string, any>;
}
/**
 * 继承这个来实现一个前处理器
 */
export declare abstract class PreProcessor implements Processor {
    type: 'pre';
    abstract process(message: UserMessage, context?: ChaiteContext): Promise<UserMessage>;
    name: string;
    id: string;
    configSchema?: Record<string, any>;
    config?: Record<string, any>;
}
/**
 * 继承这个来实现一个后处理器
 */
export declare abstract class PostProcessor implements Processor {
    type: 'post';
    abstract process(message: AssistantMessage, context?: ChaiteContext): Promise<AssistantMessage>;
    name: string;
    id: string;
    /** 默认仅在最终回复轮次执行；设为 true 可在带 toolCalls 的中间轮次也触发 */
    runOnToolCallTurn?: boolean;
    configSchema?: Record<string, any>;
    config?: Record<string, any>;
}
