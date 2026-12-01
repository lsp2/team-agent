import { useState } from 'react'
import { LibraryList } from '@/features/knowledge/library-list'
import { LibraryWorkspace } from '@/features/knowledge/library-workspace'
import type { Library } from '@/features/knowledge/api'

export function KnowledgePage({ scope, canUpload }: { configured: boolean; scope: string; canUpload: boolean }) {
  const [selected, setSelected] = useState<Library>()
  if (!selected) return <LibraryList onOpen={setSelected} />
  return <LibraryWorkspace
    library={selected}
    scope={scope}
    canUpload={canUpload}
    onBack={() => setSelected(undefined)}
    onUpdated={setSelected}
    onDeleted={() => setSelected(undefined)}
  />
}
