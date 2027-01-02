import assert from 'node:assert/strict'
import type { AppsOverview } from '../src/apps-model'
import { setup, call } from '../tests/apps-harness'

const { file, rt } = setup()
try {
  const now = Date.now()
  file.exec(`
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<100000)
    INSERT INTO app_runs(app_id,at,event,duration_ms,error,logs)
    SELECT 'app'||(i%17), ${now}-i*24000, 'schedule', i%2000,
      CASE WHEN i%9=0 THEN 'test' END, json_array(hex(zeroblob(128))) FROM n;
    INSERT INTO app_activity(app_id,at,event,effect,status)
    SELECT app_id,at,event,'{}','applied' FROM app_runs;
  `)
  const read = () => call<AppsOverview>(rt, 'apps')
  const { metrics } = await read()
  assert.ok(metrics.runs > 0 && metrics.errors > 0)
  const times: number[] = []
  for (let i = 0; i < 25; i++) {
    const start = performance.now()
    await read()
    times.push(performance.now() - start)
  }
  times.sort((a, b) => a - b)
  console.log({
    workload: 'Apps overview, local SQLite, 100k runs + 100k effects',
    runsInWindow: metrics.runs,
    requests: times.length,
    medianMs: Number(times[12].toFixed(2)),
    p95Ms: Number(times[23].toFixed(2)),
  })
} finally {
  file.close()
}
