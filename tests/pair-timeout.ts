import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { file, scenario } from './team-fixture'

test(
  '真实的五分钟测试超时，停止测试树并保留已执行改动，复核不再触发',
  { timeout: 360000 },
  async (ctx) => {
    const { e, t, send, calls } = scenario(ctx, {
      codex: [
        file(
          'timeout.test.mjs',
          "import test from 'node:test'; test('paused',async()=>new Promise(r=>setTimeout(r,320000)))\n",
        ),
      ],
    })
    e.handle({ action: 'direct', id: t.id, value: 'pair', recipients: ['codex', 'claude'] })
    send('编写长耗时测试')
    while (e.stops.has(t.id)) await delay(250)
    assert.equal(t.test?.state, '已停止')
    assert.match(t.test?.output || '', /超时/)
    assert.equal(t.runs.length, 1)
    assert.equal(t.runs[0].state, '已完成')
    assert.match(t.runs[0].reviewGap || '', /未完成/)
    assert.deepEqual(calls(), ['codex-0.txt'])
    console.log('timeout ms', t.test?.duration, 'calls', calls())
  },
)
