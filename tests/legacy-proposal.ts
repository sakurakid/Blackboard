// Seed persisted proposals from the previous version for migration and discard tests.
import { createPatch } from 'diff'
import { z } from 'zod'
import { type Proposal } from '../src/shared'
import { assertNewPath } from '../src/main/workspace'
import { redact } from '../src/main/providers'

export function suggestion(raw: string, before: Map<string, string>, dir?: string) {
  const text = z
    .string()
    .refine(
      (value) =>
        !!value.trim() &&
        Buffer.byteLength(value) <= 100000 &&
        !value.includes('\0') &&
        !value.includes('[已隐藏]') &&
        redact(value) === value,
    )
  const body = z
    .object({
      summary: z.string().trim().min(1).max(4000),
      content: text.optional(),
      files: z
        .array(z.object({ path: z.string(), content: text }).strict())
        .max(8)
        .optional(),
    })
    .strict()
    .parse(JSON.parse(raw))
  if (body.content !== undefined && (before.size !== 1 || body.files)) throw Error()
  const files =
    body.files ??
    (body.content ? [{ path: [...before.keys()][0], content: body.content }] : undefined)
  if (!files || new Set(files.map((f) => f.path)).size !== files.length) throw Error()
  const keys = files.map((f) => f.path.normalize().toLowerCase())
  if (
    new Set(keys).size !== keys.length ||
    keys.some((k) => keys.some((other) => other.startsWith(k + '/')))
  )
    throw Error('文件路径冲突')
  const changed = files.flatMap(({ path, content }) => {
    const original = before.get(path)
    if (original === undefined) {
      if (!dir) throw Error()
      assertNewPath(dir, path)
      return [{ path, content, before: '', diff: createPatch(path, '', content), create: true }]
    }
    return original === content
      ? []
      : [{ path, content, before: original, diff: createPatch(path, original, content) }]
  })
  const [first, ...more] = changed
  const proposal: Proposal | undefined = first ? { ...first, more } : undefined
  return { summary: body.summary, proposal }
}
