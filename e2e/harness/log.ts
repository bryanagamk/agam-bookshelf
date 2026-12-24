/** The JSON lines of the server as `time LEVEL message key=value …`; other lines stay as they are. */
export function readableLog(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      if (!line.startsWith('{')) return line
      try {
        const { time, level, msg, ...rest } = JSON.parse(line) as Record<string, unknown>
        const details = Object.entries(rest).map(
          ([key, value]) => `${key}=${typeof value === 'string' ? value : JSON.stringify(value)}`,
        )
        return [String(time).slice(11, 23), level, msg, ...details].join(' ')
      } catch {
        return line // cut off
      }
    })
    .join('\n')
}
