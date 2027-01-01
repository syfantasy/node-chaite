import type { Tool, ToolChoice } from '../types/index.js';
/** A fresh set belongs to one top-level sendMessage, including its tool rounds. */
export declare function mountOnDemand(resident: Tool[], candidates: Tool[], active: Set<string>, allowed?: string[], choice?: ToolChoice): Tool[];
