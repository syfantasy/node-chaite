import { HistoryMessage, AbstractHistoryManager } from '../types/index.js'

type HistoryCache = Map<string, Map<string, HistoryMessage>>

export class InMemoryHistoryManager extends AbstractHistoryManager {
  cache: HistoryCache
  private maxConversations = 500
  private maxMessagesPerConversation = 200
  constructor() {
    super()
    this.name = 'InMemoryHistoryManager'
    this.cache = new Map<string, Map<string, HistoryMessage>>()
  }
  async saveHistory(message: HistoryMessage, conversationId: string): Promise<void> {
    if (!this.cache.has(conversationId)) {
      if (this.cache.size >= this.maxConversations) {
        const oldestConv = this.cache.keys().next().value
        if (oldestConv !== undefined) this.cache.delete(oldestConv)
      }
      this.cache.set(conversationId, new Map<string, HistoryMessage>())
    }
    const convMap = this.cache.get(conversationId)!
    convMap.set(message.id, message)
    if (convMap.size > this.maxMessagesPerConversation) {
      const oldestMsg = convMap.keys().next().value
      if (oldestMsg !== undefined) convMap.delete(oldestMsg)
    }
  }

  async getHistory(messageId?: string, conversationId?: string): Promise<HistoryMessage[]> {
    if (!conversationId) {
      return []
    }
    if (!messageId) {
      throw new Error('unspecified message id is not implemented yet')
    }
    let parentId: string | null = messageId
    const histories: HistoryMessage[] = []
    while (parentId) {
      const history = await this.getOneHistory(parentId, conversationId)
      if (history) {
        histories.push(history)
        parentId = history.parentId
      } else {
        parentId = null
      }
    }
    return histories.reverse()
  }
  async deleteConversation(conversationId: string): Promise<void> {
    this.cache.delete(conversationId)
  }
  async removeHistory(messageId: string, conversationId: string): Promise<void> {
    const messages = this.cache.get(conversationId)
    const target = messages?.get(messageId)
    if (!messages || !target) return
    for (const message of messages.values()) {
      if (message.parentId === messageId) message.parentId = target.parentId
    }
    messages.delete(messageId)
  }
  async getOneHistory(messageId: string, conversationId: string): Promise<HistoryMessage | undefined> {
    return this.cache.get(conversationId)?.get(messageId)
  }

  name: string

}

export default new InMemoryHistoryManager()
