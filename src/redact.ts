export const redact = (s: string) =>
  s
    .replace(/(Bearer\s+)[^\s,"']+/gi, '$1[已隐藏]')
    .replace(
      /((?:api[-_]?key|token|password|passwd|secret|authorization)["']?\s*[:=]\s*)("(?:\\[\s\S]|[^"\\])*(?:"|\\?$)|'(?:\\[\s\S]|[^'\\])*(?:'|\\?$)|[^\s,"']+)/gi,
      (_, prefix: string, value: string) =>
        prefix +
        (value[0] === '"' ? '"[已隐藏]"' : value[0] === "'" ? "'[已隐藏]'" : '[已隐藏]'),
    )
    .replace(/(?:sk-|ghp_|github_pat_)[a-zA-Z0-9_-]{12,}/g, '[已隐藏]')
