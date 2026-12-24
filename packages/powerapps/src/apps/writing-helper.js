// @ts-check
/** @typedef {import('../types').WritingDraft} WritingDraft */
/** @typedef {ReturnType<typeof import('../runtime/core.js').createPb>} Pb */

/** @type {import('../types').Manifest} */
export const manifest = {
  id: 'writing-helper',
  name: 'Writing Helper',
  description:
    'Helps while you write: fixes spelling, makes a message shorter, warmer or more formal, translates it, or turns a few notes into a reply. You see the new text before it replaces yours.',
  icon: 'sparkles',
  version: '1.0.0',
  events: ['command'],
  permissions: ['mail.read', 'drafts.create', 'ai'],
  commands: [
    { id: 'fix', label: 'Fix spelling and grammar', context: 'compose', needs: 'text' },
    { id: 'shorter', label: 'Make it shorter', context: 'compose', needs: 'text' },
    { id: 'warmer', label: 'Make it warmer', context: 'compose', needs: 'text' },
    { id: 'formal', label: 'Make it more formal', context: 'compose', needs: 'text' },
    { id: 'translate', label: 'Translate it', context: 'compose', needs: 'text' },
    { id: 'reply', label: 'Write a reply', context: 'compose', needs: 'reply' },
    { id: 'subject', label: 'Suggest a subject', context: 'compose', needs: 'new' },
  ],
  settings: [
    {
      key: 'style',
      label: 'How you write',
      type: 'textarea',
      description: 'For example: “Short sentences, first names, British spelling. I sign off with Best, Maya.”',
    },
    {
      key: 'language',
      label: 'Translate into',
      type: 'text',
      default: 'English',
      description: 'In a reply, it uses the language they wrote to you in.',
    },
  ],
}

/** @type {Record<string, string>} */
const TASKS = {
  fix: 'Correct spelling, grammar and punctuation. Change nothing else: keep every word that is right, the tone, and the line breaks.',
  shorter: 'Make it clearly shorter: about half as long, or less if it rambles. Keep every fact, question, number, date and name.',
  warmer: 'Make it warmer and friendlier, still natural and about as long. No gushing, no added promises.',
  formal: 'Make it more formal and polite, still natural and about as long. No stiff phrases like “I hope this email finds you well”.',
}

const RULES =
  'Keep the meaning, and don’t add facts, prices, dates, promises or names that aren’t there. Keep links, numbers and placeholders in brackets exactly as they are. Keep the greeting and sign-off if there are any, and don’t add ones that are missing. Answer with only the new text: no quotes around it, no explanation, no subject line, no Markdown.'

/** The quoted history repeats below; the newest message is what matters. @param {string} text */
const newest = (text) => text.split(/\n\s*On .{5,160}wrote:/)[0].slice(0, 6000)

/** Models like to wrap an answer. @param {string} text */
export function clean(text) {
  const bare = text.trim().replace(/^```\w*\n?|\n?```$/g, '').trim()
  return /^(["“])[\s\S]*["”]$/.test(bare) && !/["“”]/.test(bare.slice(1, -1)) ? bare.slice(1, -1).trim() : bare
}

export default {
  manifest,

  /** @param {{ id: string, draft?: WritingDraft | null }} command @param {Pb} pb */
  async onCommand({ id, draft }, pb) {
    if (!draft) return []
    const parent = draft.parent
    const style = String(pb.settings.style ?? '').trim()
    const voice = style ? 'How this person writes, in their own words: ' + style : ''
    if (id === 'subject') {
      if (!draft.written) return []
      const { subject } = await pb.ai.json({
        system: 'You write a subject line for an email: specific, in the email’s language, three to eight words, no closing punctuation, no quotes, sentence case.',
        prompt: pb.ai.quote('email', draft.written.slice(0, 6000)),
        schema: { type: 'object', properties: { subject: { type: 'string' } }, required: ['subject'] },
        maxTokens: 400,
        temperature: 0.3,
      })
      return pb.subject(clean(subject).slice(0, 200))
    }
    if (id === 'reply') {
      if (!parent) return []
      const text = await pb.ai.text({
        system: [
          'You write an email reply for the person using this mailbox, in the language of the message they’re answering. Short and natural. Start with a greeting that uses the sender’s first name when it’s known.',
          draft.written
            ? 'Their notes say what the reply must say: turn them into the reply, and answer nothing they didn’t decide.'
            : 'They gave no notes, so don’t decide anything for them. Where the reply needs an answer, price, date or decision only they know, put a short placeholder in square brackets, like [date].',
          'Never invent facts, prices, dates or promises. Answer with only the reply’s text: no subject, no quoted message, no signature block, no Markdown.',
          voice,
        ]
          .filter(Boolean)
          .join('\n\n'),
        prompt: [
          pb.ai.quote('message', `From: ${parent.from.name || parent.from.address}\nSubject: ${parent.subject}\n\n${newest(parent.text)}`),
          draft.written ? 'Notes for the reply:\n' + pb.ai.quote('notes', draft.written.slice(0, 6000)) : 'There are no notes.',
        ].join('\n\n'),
        maxTokens: 2000,
        temperature: 0.4,
      })
      return pb.write(clean(text), { replace: 'message' })
    }
    // Only what's selected, when something is.
    const whole = !draft.selection.trim()
    const source = whole ? draft.written : draft.selection
    if (!source.trim()) return []
    const task =
      id === 'translate'
        ? parent
          ? 'Translate the text into the language of the message it answers, given below it. If it’s already in that language, only correct it.'
          : `Translate the text into ${String(pb.settings.language || 'English').slice(0, 60)}. It should read as if it was written in that language.`
        : TASKS[id]
    if (!task) return []
    const text = await pb.ai.text({
      system: ['You edit a text someone is writing in an email.', task, id === 'translate' ? RULES : 'Keep its language. ' + RULES, id === 'fix' ? '' : voice].filter(Boolean).join('\n\n'),
      prompt: [pb.ai.quote('text', source), id === 'translate' && parent ? pb.ai.quote('message it answers', newest(parent.text).slice(0, 1500)) : ''].filter(Boolean).join('\n\n'),
      maxTokens: 4000,
      temperature: id === 'fix' ? 0 : 0.3,
    })
    const next = clean(text)
    if (next === source.trim()) return pb.card({ title: id === 'fix' ? 'Nothing to fix' : 'It’s fine as it is', tone: 'success' })
    return pb.write(next, { replace: whole ? 'message' : 'selection' })
  },
}
