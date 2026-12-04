export function redactUrls(value: unknown): string {
  const seen = new Set<Error>()
  function describe(error: unknown): string {
    if (!(error instanceof Error)) return String(error)
    if (seen.has(error)) return ''
    seen.add(error)
    return [
      error.message,
      ...(error.cause === undefined ? [] : [describe(error.cause)]),
      ...(error instanceof AggregateError ? error.errors.map(describe) : [])
    ]
      .filter(Boolean)
      .join(' · ')
  }
  return describe(value).replace(/https?:\/\/[^\s]+/gi, '[redacted-url]')
}
