import { runCli } from './index.ts'

runCli(process.argv.slice(2))
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error('powerbox:', err instanceof Error ? err.message : String(err))
    process.exit(1)
  })
