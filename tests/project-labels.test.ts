import { strict as assert } from 'node:assert'
import test from 'node:test'
import { projectHints, projectLabel, searchText } from '../src/renderer/project-labels'

function folder(path: string, discussion = false) {
  return Object.freeze({ name: path.split(/[\\/]/).at(-1)!, id: path, path, discussion })
}
test('仅同名仓库显示足够区分的父路径，跨盘、大小写、斜杠和深层目录都能定位', () => {
  const list = [
    folder('C:\\客户甲\\App\\ui'),
    folder('D:/客户甲/app/UI'),
    folder('D:/客户乙/app/ui'),
    folder('D:/自用/ui'),
    folder('D:/api'),
  ]
  const hints = projectHints(list)
  assert.deepEqual(
    list.map((p) => projectLabel(p, hints)),
    ['C:/客户甲/App/ui', 'D:/客户甲/app/UI', '客户乙/app/ui', '自用/ui', 'api'],
  )
  assert.equal(searchText('D:\\客户乙\\App/UI'), 'd:/客户乙/app/ui')
  assert.equal(projectHints([list[0], list[4]]).size, 0)
  const long = [
    folder('D:/长期维护产品研发团队甲/web'),
    folder('D:/长期维护产品研发团队乙/web'),
  ]
  assert.deepEqual([...projectHints(long).values()], ['…团队甲', '…团队乙'])
})
test('不为自由讨论计算路径，区分共享文件夹和根目录并保持项目数据原样', () => {
  const list = [
    folder('\\\\nas-a\\src\\lib'),
    folder('\\\\nas-b\\src\\lib'),
    folder('/lib'),
    folder('/work/lib'),
    folder('/tmp/自由讨论', true),
    folder('C:/自由讨论'),
  ]
  const before = JSON.stringify(list)
  const hints = projectHints(list)
  assert.deepEqual(
    list.map((p) => projectLabel(p, hints)),
    ['nas-a/src/lib', 'nas-b/src/lib', '/lib', 'work/lib', '自由讨论', '自由讨论'],
  )
  assert.equal(hints.size, 4)
  assert.equal(JSON.stringify(list), before)
})
