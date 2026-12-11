export function endpointPath(address: string): string {
  if (!address || address.startsWith('/')) return address
  try {
    const url = new URL(address)
    return url.pathname + url.search + url.hash
  } catch {
    return address
  }
}

export function platformBase(address: string): string {
  const url = new URL(address)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Base URL 只填写协议、主机和端口')
  }
  return url.origin
}

export function platformURL(base: string, path: string, loginPage = false): string {
  const origin = platformBase(base)
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) throw new Error('接口路径须以单个 / 开头')
  const url = new URL(path, origin)
  if (url.origin !== origin || (!loginPage && url.hash)) throw new Error('接口路径无效')
  return url.href
}
