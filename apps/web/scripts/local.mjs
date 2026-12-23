import { randomBytes } from 'node:crypto'
import { writeFile } from 'node:fs/promises'

const secret = () => randomBytes(32).toString('hex')
try {
  await writeFile(
    '.env',
    [
      'BETTER_AUTH_URL=http://localhost:3000',
      'OWNER_EMAIL=owner@powerbox.test',
      'BETTER_AUTH_SECRET=' + secret(),
      'SETUP_KEY=' + secret(),
      'MAIL_DOMAINS=powerbox.test=local',
    ].join('\n') + '\n',
    { flag: 'wx', mode: 0o600 },
  )
  console.log(
    'Created apps/web/.env. Use its owner email and setup key to claim the local inbox.',
  )
} catch (error) {
  if (error.code !== 'EEXIST') throw error
}
