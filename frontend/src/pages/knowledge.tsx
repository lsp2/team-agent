import { useState } from 'react'
import { LibraryList } from '@/features/knowledge/library-list'
import { LibraryWorkspace } from '@/features/knowledge/library-workspace'
import type { Library } from '@/features/knowledge/api'

export function KnowledgePage({ scope, canUpload, canWrite, canShare }: { scope: string; canUpload: boolean; canWrite: boolean; canShare: boolean }) {
  const [selected, setSelected] = useState<Library>()
  if (!selected) return <LibraryList scope={scope} onOpen={setSelected} canWrite={canWrite} canShare={canShare} />
  return <LibraryWorkspace
    library={selected}
    scope={scope}
    canUpload={canUpload}
    onBack={() => setSelected(undefined)}
    onUpdated={value => setSelected(value.pending_action ? undefined : value)}
    onDeleted={() => setSelected(undefined)}
  />
}
