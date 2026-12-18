import { useRef, useState } from 'react'
import type { RunDifficulty } from './api'

export type ChatDraftChoice =
  | { kind: 'skill'; id: string; name: string; is_builtin?: boolean }
  | { kind: 'library'; id: string; name: string }
  | { kind: 'file'; id: string; name: string; turn_id?: string; location?: string; content_type?: string | null }

export type ChatDraft = {
  text: string
  selected: ChatDraftChoice[]
  model: string | null
  difficulty: RunDifficulty
  workspace_folder_id?: string | null
}

export const emptyChatDraft: ChatDraft = { text: '', selected: [], model: null, difficulty: 'medium', workspace_folder_id: null }

function readDraft(key: string): ChatDraft {
  try {
    const raw = sessionStorage.getItem(key)
    if (raw) {
      const value = JSON.parse(raw) as ChatDraft
      if (value && typeof value.text === 'string' && Array.isArray(value.selected)) return value
    }
  } catch {
    // Editing still works when browser storage is unavailable.
  }
  return emptyChatDraft
}

export function useChatDrafts(scope: string, key: string) {
  const cache = useRef(new Map<string, ChatDraft>())
  const [, refresh] = useState(0)
  const storageKey = (id: string) => 'chat:draft:' + scope + ':' + id
  const get = (id: string) => cache.current.get(storageKey(id)) ?? readDraft(storageKey(id))

  function update(id: string, patch: Partial<ChatDraft>) {
    const name = storageKey(id)
    const draft = { ...get(id), ...patch }
    cache.current.set(name, draft)
    try {
      if (!draft.text && !draft.selected.length && !draft.model && !draft.workspace_folder_id && draft.difficulty === 'medium') sessionStorage.removeItem(name)
      else sessionStorage.setItem(name, JSON.stringify(draft))
    } catch {
      // Keep the current draft in memory when browser storage is unavailable.
    }
    refresh((value) => value + 1)
  }

  return {
    draft: get(key),
    update: (patch: Partial<ChatDraft>) => update(key, patch),
    clear: (id: string) => update(id, emptyChatDraft),
    initializeSession: (id: string, retainInput: boolean) => {
      const draft = get(key)
      update(id, retainInput ? draft : { model: draft.model, difficulty: draft.difficulty })
      if (retainInput) update(key, { text: '', selected: [] })
    },
  }
}
