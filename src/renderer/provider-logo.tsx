import React from 'react'
import { names, type Provider } from '../shared'
import codex from './codex.svg'
import claude from './claude.svg'
import agy from './antigravity.svg'

export function Logo({ p }: { p: Provider }) {
  return <img width={16} height={16} src={{ codex, claude, google: agy }[p]} alt={names[p]} />
}
