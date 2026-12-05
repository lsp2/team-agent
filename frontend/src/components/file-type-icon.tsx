import { Archive, File, FileAudio, FileCode, FileImage, FileSpreadsheet, FileText, FileType, FileVideo, Presentation } from 'lucide-react'
import { codeLanguages, fileExtension } from '@/lib/file-formats'
import { cn } from '@/lib/utils'

const types = new Map(Object.entries({
  pdf: [FileType, 'text-red-600'],
  csv: [FileSpreadsheet, 'text-emerald-600'], tsv: [FileSpreadsheet, 'text-emerald-600'],
  xls: [FileSpreadsheet, 'text-emerald-600'], xlsx: [FileSpreadsheet, 'text-emerald-600'], ods: [FileSpreadsheet, 'text-emerald-600'],
  doc: [FileText, 'text-blue-600'], docx: [FileText, 'text-blue-600'], odt: [FileText, 'text-blue-600'],
  ppt: [Presentation, 'text-orange-600'], pptx: [Presentation, 'text-orange-600'],
  png: [FileImage, 'text-violet-600'], jpg: [FileImage, 'text-violet-600'], jpeg: [FileImage, 'text-violet-600'],
  gif: [FileImage, 'text-violet-600'], webp: [FileImage, 'text-violet-600'], bmp: [FileImage, 'text-violet-600'],
  zip: [Archive, 'text-amber-700'], tar: [Archive, 'text-amber-700'], gz: [Archive, 'text-amber-700'],
  rar: [Archive, 'text-amber-700'], '7z': [Archive, 'text-amber-700'],
  txt: [FileText, 'text-muted-foreground'], md: [FileText, 'text-muted-foreground'], log: [FileText, 'text-muted-foreground'],
} as const))

export function FileTypeIcon({ file, className }: { file: { name: string; content_type?: string | null }; className?: string }) {
  const extension = fileExtension(file.name)
  const category = file.content_type?.split('/')[0]
  const [Icon, color] = types.get(extension) ?? (
    category === 'image' ? [FileImage, 'text-violet-600'] :
      category === 'audio' ? [FileAudio, 'text-muted-foreground'] :
        category === 'video' ? [FileVideo, 'text-muted-foreground'] :
          codeLanguages.has(extension) ? [FileCode, 'text-sky-700'] :
            category === 'text' ? [FileText, 'text-muted-foreground'] : [File, 'text-muted-foreground']
  )
  return <Icon aria-hidden='true' data-file-type-icon='' className={cn('size-4 shrink-0', color, className)} />
}
