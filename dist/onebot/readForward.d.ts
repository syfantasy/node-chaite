import type { Tool } from '../core/types/index.js';
export declare function createReadForward(event: any, budget: {
    calls: number;
    chars: number;
}): Tool | undefined;
