import { readFileSync } from 'node:fs'
import ts from 'typescript'

const rules = JSON.parse(readFileSync('src/services/button-events.json', 'utf8'))
const seen = new Set()
const tracked = new Set()
const required = new Set(['first_pick','draw_complete','question_submitted','free_question','paid_question'])
let errors = 0

function names(node) {
  if (node && ts.isJsxExpression(node)) return names(node.expression)
  if (node && ts.isConditionalExpression(node)) return [...names(node.whenTrue), ...names(node.whenFalse)]
  return [node && ts.isStringLiteral(node) ? node.text : '']
}

for (const file of ts.sys.readDirectory('src', ['.tsx', '.jsx', '.ts'])) {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
  function inspect(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'track') {
      for (const event of names(node.arguments[0])) tracked.add(event)
    }
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const attr = key => node.attributes.properties.find(a => ts.isJsxAttribute(a) && a.name.text === key)?.initializer
      const tag = node.tagName.getText(source)
      if (tag === 'button' || tag === 'a' || names(attr('role')).includes('button')
        || (tag === 'input' && names(attr('type')).some(t => ['button','submit','image'].includes(t)))) {
        const fail = message => {
          const { line } = source.getLineAndCharacterOfPosition(node.getStart(source))
          console.error(file + ':' + (line + 1) + ' ' + message)
          errors++
        }
        for (const name of names(attr('data-action'))) {
          if (!Object.hasOwn(rules, name)) {
            fail('按钮缺少可识别的 data-action 或未登记统计口径 ' + name)
            continue
          }
          const key = tag + '/' + name
          if (seen.has(key)) fail('重复的按钮入口 ' + key)
          seen.add(key)
          const rule = rules[name]
          if (name === 'retry-preview' && rule !== 'preview_retry') fail('预览重试必须独立统计')
          if (rule && rule !== 'form' && !attr('onClick')) fail(name + ' 缺少点击处理')
          if (rule && rule !== 'form' && rule !== 'milestone') required.add(rule)
          if (['checkout', 'cards'].includes(name) && !attr('data-opens-payment')) fail(name + ' 未标记支付弹窗条件')
          if (attr('href')?.getText(source) === '{lineUrl}' && rule !== 'line_link') fail('LINE 链接没有登记点击事件')
        }
      }
    }
    ts.forEachChild(node, inspect)
  }
  inspect(source)
}
for (const name of Object.keys(rules)) {
  if (![...seen].some(key => key.endsWith('/' + name))) throw new Error('按钮登记已失效 ' + name)
}
for (const event of required) {
  if (!tracked.has(event)) throw new Error('缺少米拉操作埋点 ' + event)
}
if (errors) throw new Error('米拉按钮统计检查失败，共 ' + errors + ' 处')
console.log('米拉按钮统计检查通过，共 ' + seen.size + ' 个入口')
