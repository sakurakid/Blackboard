import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { directKey } from '../src/direct'
import { Engine } from '../src/main/engine'
import { hash } from '../src/main/workspace'
import { providers, type Provider, type Tool } from '../src/shared'
const { writeCli } = require('./fixture-cli.cjs')

export type Reply = {
  answer: string
  remove?: string
  write?: { path: string; content: string }
  gate?: string
  exitGate?: string
  exitCode?: number
  fail?: boolean
  partial?: string
}
export const step = (id: string, provider: Provider, ...after: string[]) => ({
  id,
  provider,
  instruction: '处理步骤 ' + id,
  after,
})
type PlannedStep = ReturnType<typeof step> & { files?: string[]; readonly?: boolean }
export const plan = (...dispatch: PlannedStep[]): Reply => ({
  answer: JSON.stringify({ dispatch }),
})
export const file = (path: string, content: string, gate?: string): Reply => ({
  answer: '已处理 ' + path,
  write: { path, content },
  gate,
})

// Each invocation records its actual stdin before it can reply. A file barrier lets the
// test hold one process open until an independent process has demonstrably started.
const cli = String.raw`#!/usr/bin/env node
if (process.argv.includes('--version')) { console.log('fixture'); process.exit(0) }
const fs = require('node:fs'), path = require('node:path')
const name = path.basename(process.argv[1])
const provider = name === 'agy' ? 'google' : name
const queue = JSON.parse(fs.readFileSync(path.join(__dirname,'replies.json'), 'utf8'))[provider] || []
if (process.argv[2] === 'acp') throw Error('Use an ACP fixture for Antigravity image requests')
const raw = fs.readFileSync(0, 'utf8')
const prompt = provider === 'google' ? JSON.parse(raw).message.content : raw
const disk = {cwd: process.cwd(), args: process.argv.slice(2), files: {}}
for(const f of ['rotation.ts','src/value.js','src/fee.js','value.js','api.js','fast.js','split.js']){
 if(fs.existsSync(f))disk.files[f]=fs.readFileSync(f,'utf8')
}
// Reserve a unique invocation with the snapshot, then publish the prompt
// atomically. Both calls() and called() see it only when both files are ready.
let i = 0, dest
for (;;) {
  dest = path.join(__dirname,provider+'-'+i+'.txt')
  try { fs.writeFileSync(dest+'.json', JSON.stringify(disk), {flag:'wx'}); break }
  catch (e) { if (e.code !== 'EEXIST') throw e; i++ }
}
fs.writeFileSync(dest+'.pending', prompt)
fs.renameSync(dest+'.pending',dest)
if (!queue[i]) throw Error('unexpected CLI invocation')
const {answer, gate, fail, partial, write, remove} = queue[i]
if (partial) {
  console.log(JSON.stringify({type:'stream_event',event:{type:'content_block_delta',delta:{type:'thinking_delta',thinking:'not for display'}}}))
  console.log(JSON.stringify(provider==='claude'
    ? {type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text:partial}}}
    : {type:'response.output_text.delta',delta:partial}))
}
const end = Date.now()+12000
function reply() {
  if (Date.now() >= end) throw Error('barrier timeout')
  if (gate && !fs.existsSync(path.join(__dirname,gate))) return setTimeout(reply,15)
  if(remove)fs.unlinkSync(remove)
  if(write){
    fs.mkdirSync(path.dirname(write.path),{recursive:true})
    fs.writeFileSync(write.path,write.content)
  }
  if (fail) process.exit(2)
  console.log(JSON.stringify(provider==='codex'
    ? {type:'item.completed',item:{type:'agent_message',text:answer}}
    : provider==='claude' ? {type:'result',result:answer}
    : {event:'result',result:{status:'SUCCESS',response:answer}}))
  if(provider==='codex')console.log(JSON.stringify({type:'turn.completed'}))
  const {exitGate,exitCode}=queue[i]
  if(exitGate){
    function close(){
      if(Date.now()>=end)throw Error('exit gate timeout')
      if(!fs.existsSync(path.join(__dirname,exitGate)))return setTimeout(close,15)
      process.exitCode=exitCode||0
    }
    close()
  }
}
reply()
`

export async function until(predicate: () => boolean, reason: string) {
  const deadline = Date.now() + 16000
  while (!predicate()) {
    if (Date.now() > deadline) assert.fail(reason)
    await delay(20)
  }
}

export function scenario(
  ctx: TestContext,
  replies: Partial<Record<Provider, Reply[]>>,
  provider: Provider = 'codex',
) {
  const base = path.resolve('.local-data/checks')
  fs.mkdirSync(base, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, 'team-'))
  fs.writeFileSync(path.join(root, 'replies.json'), JSON.stringify(replies))
  // Launch the actual fixture for every answer, but avoid three extra
  // --version processes for each independent conversation.
  const detected: Partial<Record<Provider, Tool>> = {}
  for (const p of providers) {
    const file = writeCli(root, p === 'google' ? 'agy' : p, cli)
    detected[p] = {
      path: file,
      paths: [file],
      version: 'fixture',
      account: '默认',
      profiles: [{ name: '默认', windows: [] }],
    }
  }
  const e = new Engine(root, undefined, false, detected)
  for (const p of providers) assert.equal(path.dirname(e.db.tools[p].path), root)
  e.db.tools.google.catalog = [{ label: 'Gemini', id: 'gemini-check' }]
  e.handle({ action: 'sample' })
  const t = e.db.tasks[0],
    id = t.id
  ctx.after(async () => {
    for (const stop of [...e.stops.values()]) stop()
    await until(() => !e.stops.size, '子进程未在测试结束时退出')
    fs.rmSync(root, { force: true, recursive: true })
  })
  e.handle({ action: 'model', id, provider, model: e.catalog(provider)[0].label })
  const act = (action: string, value = '', version?: string) =>
    e.handle({ action, id, value, version })
  const send = (message: string) => {
    act('draft', message)
    e.handle({
      action: 'send',
      id,
      value: message,
      version: hash(e.detail(t).context),
      directKey: directKey(t.direct),
    })
  }
  const done = () => until(() => !e.stops.has(id), '任务未结束')
  const called = (name: string) => fs.existsSync(path.join(root, name + '.txt'))
  const stdin = (name: string) => fs.readFileSync(path.join(root, name + '.txt'), 'utf8')
  const calls = () =>
    fs
      .readdirSync(root)
      .filter((f) => f.endsWith('.txt'))
      .sort()
  const release = (name: string) => fs.writeFileSync(path.join(root, name), '')
  const disk = (name: string) =>
    JSON.parse(fs.readFileSync(path.join(root, name + '.txt.json'), 'utf8'))
  return { t, e, disk, act, send, done, called, stdin, calls, release, root }
}
