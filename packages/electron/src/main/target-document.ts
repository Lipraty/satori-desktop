export function matchesTargetDocument(target: URL, source: string): boolean {
  const url = URL.parse(source)
  return url !== null
    && url.protocol === target.protocol
    && url.origin === target.origin
    && url.host === target.host // file: URLs all have an opaque origin.
    && url.username === target.username
    && url.password === target.password
    && url.pathname === target.pathname
    && url.search === target.search
}
