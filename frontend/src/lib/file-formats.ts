import type { BundledLanguage } from 'shiki'

export const codeLanguages = new Map(Object.entries({
  py: 'python', js: 'javascript', jsx: 'jsx', ts: 'typescript', tsx: 'tsx',
  css: 'css', html: 'html', sql: 'sql', sh: 'bash', ps1: 'powershell',
  java: 'java', go: 'go', rs: 'rust', cpp: 'cpp', c: 'c', cs: 'csharp',
  json: 'json', xml: 'xml', yaml: 'yaml', yml: 'yaml',
  txt: 'text', log: 'text',
}) as [string, BundledLanguage][])
export const mimeByExtension = new Map(Object.entries({
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  csv: 'text/csv', tsv: 'text/tab-separated-values',
  txt: 'text/plain', log: 'text/plain', md: 'text/markdown', json: 'application/json',
  xml: 'application/xml', yaml: 'text/yaml', yml: 'text/yaml',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
}))

export function fileExtension(name: string) {
  return name.match(/\.([^.]+)$/)?.[1].toLowerCase() ?? ''
}

export function supportsPersonalUpload(name: string) {
  const extension = fileExtension(name)
  return mimeByExtension.has(extension) || codeLanguages.has(extension)
}

export const personalUploadAccept = [...new Set([...mimeByExtension.keys(), ...codeLanguages.keys()])]
  .map((extension) => '.' + extension).join(',')
