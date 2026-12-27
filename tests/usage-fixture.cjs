// Share local account discovery and usage responses across the Windows quota tests.
function usageMock(before = '') {
  return String.raw`#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const args = process.argv.slice(2)
const mode = fs.readFileSync(path.join(__dirname, 'mode'), 'utf8')
${before}
const expired = mode === 'logout'
const partner=mode.startsWith('partner-')
function reply(data) { console.log(JSON.stringify(data)) }
if (args.includes('--version')) return console.log('fixture')
if (args[0]==='models' && partner) {
  const ids=mode==='partner-only'?[]:['gemini-base Gemini Base','gemini-pro-high Gemini Pro (High)','gemini-pro-low Gemini Pro (Low)']
  if(mode!=='partner-gone')ids.push('claude-opus-high Claude Opus 5.5 (High)','claude-opus-low Claude Opus 5.5 (Low)','claude-sonnet-high Claude Sonnet 5.5 (High)')
  if(mode==='partner-all')ids.push('gpt-mock GPT Mock')
  return console.log(ids.join('\n'))
}
if (args[0] === 'models') return console.log('gemini-local-high Gemini Local (High)\ngemini-local-low Gemini Local (Low)\ngemini-test Gemini Test')
if (args[0] === 'login') {
  if (expired) process.exit(1)
  return console.log('example@example.org')
}
if (args[0] === 'auth') return reply({loggedIn: mode === 'three'||mode==='partner-all'})
const now = Date.now()
if (args[0] === 'usage') {
  const bucket = (window, remaining_fraction) => ({
    window, remaining_fraction, reset_time: new Date(now + (window === '5h' ? 1 : 60)*3600000).toISOString(),
  })
  return reply({command:{data:{groups:[
    {name:'Claude and GPT models', buckets:partner ? (mode==='partner-unknown'?[]:[bucket('weekly', 0.71),bucket('5h',mode==='partner-zero'?0:mode==='partner-tiny'?0.004:0.39)]) : [bucket('weekly', 0.03)]},
    {name:'Gemini Models', buckets:[bucket('weekly', 0.76), bucket('5h',mode === 'three'? 0 : 0.93)]},
  ]}}})
}
if (partner && path.basename(process.argv[1])==='agy' && args.includes('--model')) {
  const prompt=JSON.parse(fs.readFileSync(0,'utf8')).message.content
  const id=args[args.indexOf('--model')+1]
  fs.appendFileSync(path.join(__dirname,'sent.jsonl'),JSON.stringify({id,prompt,args})+'\n')
  if(mode==='partner-fail') process.exit(2)
  return reply({event:'result',result:{status:'SUCCESS',response:'只读提问已完成'}})
}
if (args[0] !== 'app-server') {
  fs.writeFileSync(path.join(__dirname,'unexpected-call'),'unexpected')
  process.exit(2)
}
const second = path.basename(process.env.CODEX_HOME) === '个人'
const limit = (windowDurationMins, usedPercent) => ({
  windowDurationMins, usedPercent, resetsAt: Math.floor(now/1000) + windowDurationMins*30
})
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const {id, method} = JSON.parse(line)
  if (method === 'initialized') return
  const account = expired ? null : { type:'chatgpt', email:second ? 'me@example.org':'test@example.org',planType:'plus' }
  if (method === 'account/rateLimits/read' && mode === 'cache') return reply({id,error:{message:'429'}})
  const result = {
    initialize:{},
    'account/read':{account},
    'model/list':{data:(mode==='many'
      ? Array.from({ length: 24 }, (_, i) => 'Series research checkpoint ' + String(i + 1).padStart(2,'0'))
      : [mode==='long'?'加长型号名称'.repeat(8)+'甲':'GPT Local','GPT Test','GPT Preview','GPT Development','GPT Review']).map((displayName,i)=>({id:'gpt-local-'+i,displayName}))},
    'account/rateLimits/read':{rateLimits:{primary:limit(300,second ? 0 : 38),secondary:limit(10080,second ? 0 : 13)}}
  }[method]
  reply({id,result})
})
`
}
module.exports = { mock: usageMock(), usageMock }
