import { useQueries } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { FileTree, FileTreeFile, FileTreeFolder } from '@/components/ai-elements/file-tree'
import { Button } from '@/components/ui/button'
import { libraryPath, request, type Folder, type LibraryDocument } from '@/features/knowledge/api'
import type { ChatLibrary } from './api'

const libraryKey = (id: string) => 'library:' + id
const folderKey = (id: string) => 'folder:' + id
const documentKey = (id: string) => 'document:' + id

export function KnowledgeTree({ libraries, scope, loading, onPreview }: {
  libraries: ChatLibrary[]
  scope: string
  loading: boolean
  onPreview: (library: ChatLibrary, document: LibraryDocument) => void
}) {
  const [expanded, setExpanded] = useState(new Set<string>())
  const [selected, setSelected] = useState<string>()
  const queries = useQueries({ queries: libraries.map((library) => ({
    queryKey: ['chat', scope, 'knowledge-tree', library.id],
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const path = libraryPath(library.id)
      const [folders, documents] = await Promise.all([
        request<{ items: Folder[] }>(path + '/folders', { signal }),
        request<{ items: LibraryDocument[] }>(path + '/documents', { signal }),
      ])
      return { folders: folders.items, documents: documents.items }
    },
    enabled: expanded.has(libraryKey(library.id)),
  })) })

  if (loading) return <p role='status' className='text-sm text-muted-foreground'>正在加载知识库…</p>
  if (!libraries.length) return <p className='text-sm text-muted-foreground'>此智能体暂无可访问的知识库。</p>

  function select(path: string) {
    if (!path.startsWith('document:')) {
      setExpanded((current) => {
        const next = new Set(current)
        if (next.has(path)) next.delete(path)
        else next.add(path)
        return next
      })
      return
    }
    for (const [index, query] of queries.entries()) {
      if (!expanded.has(libraryKey(libraries[index].id)) || !query.isSuccess) continue
      const document = query.data.documents.find((item) => documentKey(item.id) === path)
      if (document) {
        setSelected(path)
        onPreview(libraries[index], document)
        return
      }
    }
  }

  return (
    <FileTree aria-label='知识库文件目录' className='w-full min-w-0 rounded-none border-0 bg-transparent [&>div]:p-0' expanded={expanded}
      selectedPath={selected} onExpandedChange={setExpanded} onSelect={select}>
      {libraries.map((library, index) => {
        const query = queries[index]
        const path = libraryKey(library.id)
        return (
          <FileTreeFolder key={library.id} path={path} name={library.name}>
            {expanded.has(path) && (
              query.isError ? <Button type='button' size='sm' variant='ghost' onClick={() => void query.refetch()}>重新加载</Button> :
              !query.data ? <p role='status' className='p-2 text-xs text-muted-foreground'>正在加载目录…</p> :
              <KnowledgeContents {...query.data} />
            )}
          </FileTreeFolder>
        )
      })}
    </FileTree>
  )
}

function KnowledgeContents({ folders, documents }: { folders: Folder[]; documents: LibraryDocument[] }) {
  const entries = new Map<string | null, { folders: Folder[]; documents: LibraryDocument[] }>()
  function childrenOf(id: string | null) {
    const current = entries.get(id) ?? { folders: [], documents: [] }
    entries.set(id, current)
    return current
  }
  for (const folder of folders) childrenOf(folder.parent_id).folders.push(folder)
  for (const document of documents) childrenOf(document.folder_id).documents.push(document)

  function render(parent: string | null): ReactNode {
    const children = entries.get(parent)
    if (!children) return <p className='p-2 text-xs text-muted-foreground'>暂无文档</p>
    return (
      <>
        {children.folders.map((folder) => (
          <FileTreeFolder key={folder.id} path={folderKey(folder.id)} name={folder.name}>{render(folder.id)}</FileTreeFolder>
        ))}
        {children.documents.map((document) => (
          <FileTreeFile key={document.id} path={documentKey(document.id)} name={document.name} title={document.name} />
        ))}
      </>
    )
  }
  return render(null)
}
