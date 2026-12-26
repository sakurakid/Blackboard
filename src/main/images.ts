import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Run } from '../shared'
type Images = NonNullable<Run['images']>
function add(r: Run, src: string, name: string) {
  const images: Images = (r.images ??= [])
  if (
    images.length < 4 &&
    !images.some((x) => x.src === src) &&
    images.reduce((n, x) => n + x.src.length, src.length) <= 4_500_000
  )
    images.push({ src, name: name.slice(0, 100) || '图片' })
}
export function svg(r: Run, xml: string, name: string) {
  if (
    Buffer.byteLength(xml) > 100000 ||
    !/^<svg[\s>]/i.test(xml.trim()) ||
    !/<\/svg>$/i.test(xml.trim()) ||
    /<!|<\?|<(?!\/?(?:svg|g|defs|linearGradient|radialGradient|stop|circle|ellipse|rect|line|path|text|tspan|title|desc|polyline|polygon)\b)|\bon\w+\s*=|href|url\s*\(\s*[^#]|@import|javascript:|\\|&#/i.test(
      xml,
    )
  )
    return
  add(r, 'data:image/svg+xml;base64,' + Buffer.from(xml).toString('base64'), name)
}
export function rasterType(b: Buffer) {
  const sig = b.subarray(0, 12).toString('hex')
  return sig.startsWith('89504e470d0a1a0a')
    ? 'png'
    : sig.startsWith('ffd8ff')
      ? 'jpeg'
      : sig.startsWith('47494638')
        ? 'gif'
        : /^52494646.{8}57454250/.test(sig)
          ? 'webp'
          : ''
}
function raster(r: Run, data: unknown, name = '图片') {
  if (typeof data !== 'string' || data.length > 4000000) return
  const b = Buffer.from(data.replace(/^data:image\/[\w+.-]+;base64,/, ''), 'base64')
  const type = rasterType(b)
  if (type) add(r, 'data:image/' + type + ';base64,' + b.toString('base64'), name)
}
export function capture(r: Run, event: any, content: string, dir: string) {
  const local = (value: unknown, name: string) => {
    if (typeof value !== 'string' || !/\.(png|jpe?g|webp|gif)$/i.test(value) || value.length > 512)
      return
    try {
      const file = path.resolve(dir, value)
      if (!file.startsWith(dir + path.sep) || fs.realpathSync(file) !== file) return
      const stat = fs.lstatSync(file)
      if (stat.isFile() && stat.nlink === 1 && stat.size <= 3000000)
        raster(r, fs.readFileSync(file).toString('base64'), name)
    } catch {}
  }
  const blocks = event.message?.content ?? event.result?.parts ?? event.item?.content
  if (Array.isArray(blocks) && event.type !== 'user')
    for (const block of blocks) {
      if (block?.type === 'image') raster(r, block.source?.data)
      raster(r, block?.inlineData?.data ?? block?.inline_data?.data)
    }
  if (
    event.type === 'item.completed' &&
    ['image_generation', 'image_generation_call'].includes(event.item?.type)
  ) {
    raster(r, event.item.result)
    local(event.item.path, '图片')
  }
  return content
    .replace(/!\[([^\]\n]{0,120})\]\(([^)\n]+)\)/g, (match, name, value) => {
      const count = r.images?.length || 0
      if (value.startsWith('data:image/')) raster(r, value, name)
      else if (!r.native) local(value, name)
      return (r.images?.length || 0) > count
        ? ''
        : value.startsWith('data:')
          ? '[图片不可用]'
          : match
    })
    .replace(/\x60{3}svg\s*([\s\S]*?)\x60{3}/gi, (match, xml) => {
      const count = r.images?.length || 0
      svg(r, xml, '图示')
      return (r.images?.length || 0) > count ? '' : match
    })
    .trim()
}

// Keep image bytes out of task snapshots and per-keystroke draft writes.
export function storeImages(root: string, r: Run) {
  const dir = path.join(root, 'images')
  for (const image of r.images || []) {
    if (!image.src.startsWith('data:image/')) continue
    const key = randomUUID()
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      fs.writeFileSync(path.join(dir, key), image.src, { mode: 0o600, flag: 'wx', flush: true })
      image.src = key
    } catch {
      /* Retain the inline source if attachment storage is unavailable. */
    }
  }
}
export function loadImage(root: string, key: string) {
  if (typeof key !== 'string' || !/^([a-f0-9]{8}-)([a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(key))
    throw Error('图片编号无效')
  const file = path.join(root, 'images', key)
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.size > 4500000 || fs.realpathSync(file) !== file)
    throw Error('图片不可用')
  const data = fs.readFileSync(file, 'ascii')
  if (!/^data:image\/(png|jpeg|gif|webp|svg\+xml);base64,/.test(data)) throw Error('图片格式无效')
  return data
}

export function attach(root: string, value: string) {
  if (!/^data:image\/(?:png|jpeg|webp);base64,/.test(value))
    throw Error('请选择 PNG、JPEG 或 WebP 图片')
  const holder = {} as Run
  raster(holder, value, '图片')
  const image = holder.images?.[0]
  if (!image) throw Error('图片无效或过大，请换一张')
  storeImages(root, holder)
  if (image.src.startsWith('data:')) throw Error('无法保存图片')
  return image
}
