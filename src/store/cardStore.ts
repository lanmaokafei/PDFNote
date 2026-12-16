import { create } from 'zustand'
import type { Card, CreateCardInput } from '../domain/card'
import * as api from '../services/pdfnote'
import { notifyCardTrashed } from '../features/card/trash'
import { pushUndo } from '../features/undo/undoStack'

interface CardState {
  cardsById: Record<string, Card>
  /** 是否已完整拉过一次卡片；用于避免各视图重复全量加载。 */
  loaded: boolean
  loadCards: () => Promise<void>
  /** 只有之前已经加载过才刷新；资料库等不关心卡片的视图不会触发全量加载。 */
  reloadCardsIfLoaded: () => Promise<void>
  createCard: (input: CreateCardInput, options?: { undoable?: boolean }) => Promise<Card>
  removeFromMindmap: (id: string, canvasId?: string) => Promise<void>
  deleteCard: (id: string) => Promise<void>
}

export const useCardStore = create<CardState>((set, get) => ({
  cardsById: {},
  loaded: false,

  loadCards: async () => {
    const cards = await api.listCards()
    set({
      cardsById: Object.fromEntries(cards.map((card) => [card.id, card])),
      loaded: true,
    })
  },

  reloadCardsIfLoaded: async () => {
    if (!get().loaded) return
    await get().loadCards()
  },

  createCard: async (input, options) => {
    const card = await api.createCard(input)
    set((state) => ({
      cardsById: { ...state.cardsById, [card.id]: card },
    }))
    // 批量建骨架时不该给每张卡都塞一条撤销记录。
    if (options?.undoable !== false) {
      pushUndo({
        label: '新建卡片',
        undo: async () => {
          await api.deleteCard(card.id)
          set((state) => {
            const next = { ...state.cardsById }
            delete next[card.id]
            return { cardsById: next }
          })
          window.dispatchEvent(new CustomEvent('pdfnote:card-deleted', { detail: { cardId: card.id } }))
        },
        redo: async () => {
          const restored = await api.restoreCard(card.id)
          set((state) => ({ cardsById: { ...state.cardsById, [restored.id]: restored } }))
        },
      })
    }
    return card
  },

  removeFromMindmap: async (id, canvasId) => {
    await api.removeCardFromMindmap(id, canvasId)
    set((state) => {
      const card = state.cardsById[id]
      if (!card) return state
      return {
        cardsById: {
          ...state.cardsById,
          [id]: { ...card, surface_mindmap: false, parent_id: null },
        },
      }
    })
  },

  deleteCard: async (id) => {
    await api.deleteCard(id)
    set((state) => {
      const next = { ...state.cardsById }
      delete next[id]
      return { cardsById: next }
    })
    // PDF 工作区的标注缓存不依赖卡片列表，必须显式通知它清理，
    // 否则页面上会残留“幽灵标注”，点击删除时后端返回 annotation not found。
    window.dispatchEvent(new CustomEvent('pdfnote:card-deleted', { detail: { cardId: id } }))
    // 软删除：通知 App 弹出「撤销」（⌘Z 同样可用）。
    notifyCardTrashed([id])
  },
}))
