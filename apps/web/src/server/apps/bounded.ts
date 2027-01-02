import { Problem } from '../access'

export async function boundedText(response: Response, limit: number) {
  if (!response.body) throw new Problem(502, 'No response body.')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let bytes = 0
  let text = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return text + decoder.decode()
      bytes += value.byteLength
      if (bytes > limit) throw new Problem(502, 'Response exceeded the size limit.')
      text += decoder.decode(value, { stream: true })
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}
