const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Splits text around "@name" for the given names: ['hi ', { name: 'Ann Lee' }, '!'].
// Longer names are tried first, so "@Ann Lee" is never read as "@Ann".
export function splitMentions(text, names) {
  const wanted = names.filter(Boolean).sort((a, b) => b.length - a.length)
  if (wanted.length === 0) return [text]
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}_])@(${wanted.map(escape).join('|')})(?![\\p{L}\\p{N}_])`,
    'gu',
  )
  const parts = []
  let end = 0
  for (const match of text.matchAll(pattern)) {
    if (match.index > end) parts.push(text.slice(end, match.index))
    parts.push({ name: match[1] })
    end = match.index + match[0].length
  }
  if (end < text.length) parts.push(text.slice(end))
  return parts
}

// What is being typed after an "@" just before the caret, or null. Names have
// spaces, so this only ends once a whole name and a space have been typed.
export function mentionQuery(text, caret, names) {
  const match = /(?:^|\s)@([^@\n]{0,40})$/.exec(text.slice(0, caret))
  if (!match || /^\s/.test(match[1])) return null
  const query = match[1].toLowerCase()
  return names.some((name) => query.startsWith(`${name.toLowerCase()} `)) ? null : query
}
