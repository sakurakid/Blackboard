import { compareLabel } from '../direct'
import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { FileText, ImagePlus, Plus, MessagesSquare, ScanEye, UserCheck } from 'lucide-react'
import { type Provider } from '../shared'
import { Floating, type Act } from './pickers'
import './attachments.css'

const pasteShortcut = navigator.platform.includes('Mac') ? '⌘V' : 'Ctrl V'
const accepted = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

async function encode(f: File) {
  if (!accepted.includes(f.type.toLowerCase()) || f.size > 16 * 1024 * 1024)
    throw Error('支持 16 MB 以内的 PNG、JPEG、WebP 或 GIF')
  const bitmap = await createImageBitmap(f).catch(() => {
    throw Error('无法读取图片，请检查文件后重试')
  })
  const canvas = document.createElement('canvas')
  try {
    const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height))
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw Error('无法处理图片，请稍后重试')
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  } finally {
    bitmap.close()
  }
  // Re-encode pixels locally so EXIF and private metadata never enter prompts.
  let value = canvas.toDataURL('image/png')
  if (value.length > 3700000) value = canvas.toDataURL('image/jpeg', 0.86)
  if (value.length > 3950000) throw Error('图片过大，请裁剪后重试')
  return value
}

// Some clipboards include a local path or a data URL alongside the image.
function insertCaption(input: HTMLTextAreaElement, clipboard: DataTransfer) {
  const text = clipboard.getData('text/plain').replace(/\r\n?/g, '\n')
  const caption = text.trim()
  if (!caption || /^(?:file:|data:image\/|blob:|\/|[a-z]:[\\/]|\\\\)/i.test(caption)) return
  if (Array.from(clipboard.files).some((f) => f.name === caption)) return
  const room = input.maxLength - input.value.length + input.selectionEnd - input.selectionStart
  if (room <= 0) return
  const data = text.slice(0, room)
  input.setRangeText(data, input.selectionStart, input.selectionEnd, 'end')
  input.dispatchEvent(
    new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste', data }),
  )
}

export function useImages(
  id: string | undefined,
  act: Act,
  error: (s: string) => void,
  disabledForText = false,
  shortcuts?: {
    discussion?: boolean
    begin?: () => Promise<string | undefined>
    startPaste?: () =>
      { inputTurn: number | Promise<number | undefined>; finish: () => void } | undefined
    assign?: () => void
    review?: () => void
    compare?: Provider[]
    choose: () => void
  },
) {
  const file = useRef<HTMLInputElement>(null)
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const [uploading, upload] = useState(false)
  const encoding = useRef(false)
  const [dragging, drag] = useState(false)
  const close = () => setAnchor(null)
  useEffect(() => {
    close()
    drag(false)
  }, [id])

  async function add(files: File[]) {
    if ((!id && !shortcuts?.begin) || !files.length) return
    if (encoding.current) return error('正在处理图片，请稍后重试')
    if (files.some((f) => !f.type.startsWith('image/')))
      return error(
        shortcuts?.discussion
          ? '可以粘贴文字或拖入图片'
          : '拖入和粘贴仅支持图片，项目文件请点 + 选择「引用文本文件」',
      )
    if (files.length > 4) return error('每次最多附 4 张图片')
    encoding.current = true
    upload(true)
    const paste = shortcuts?.startPaste?.()
    try {
      let target = id
      for (const f of files) {
        const value = await encode(f)
        target ??= await shortcuts?.begin?.()
        if (
          !target ||
          !(await act({
            action: 'attach',
            id: target,
            value,
            inputTurn: await paste?.inputTurn,
          }))
        )
          break
      }
    } catch (e) {
      error(e instanceof Error ? e.message : '图片读取失败')
    } finally {
      encoding.current = false
      upload(false)
      paste?.finish()
    }
  }
  const handlers: React.HTMLAttributes<HTMLDivElement> = {
    onPaste: (e) => {
      const files = Array.from(e.clipboardData.files)
      if (!files.length) return
      e.preventDefault()
      close()
      const input = e.currentTarget.querySelector('textarea')
      if (!input || input.readOnly) return
      if (files.every((f) => f.type.startsWith('image/'))) {
        input.focus()
        insertCaption(input, e.clipboardData)
      }
      void add(files)
    },
    onDragOver: (e) => {
      if (e.dataTransfer.types.includes('Files')) {
        e.preventDefault()
        const items = Array.from(e.dataTransfer.items).filter((item) => item.kind === 'file')
        drag(items.every((item) => !item.type || item.type.startsWith('image/')))
      }
    },
    onDragLeave: (e) => {
      if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget))
        drag(false)
    },
    onDrop: (e) => {
      drag(false)
      if (!e.dataTransfer.types.includes('Files')) return
      e.preventDefault()
      close()
      const input = e.currentTarget.querySelector('textarea')
      if (!input || input.readOnly) return
      input.focus()
      void add([...e.dataTransfer.files])
    },
  }
  function choose(text: boolean) {
    close()
    anchor?.closest('.box')?.querySelector('textarea')?.focus()
    if (text) void act({ action: 'reference', id })
    else file.current?.click()
  }
  function prepare() {
    close()
    shortcuts?.choose()
  }
  const button = (
    <>
      <input
        ref={file}
        type="file"
        hidden
        multiple
        accept={accepted.join(',')}
        onChange={(e) => {
          void add([...(e.target.files || [])])
          e.target.value = ''
        }}
      />
      <button
        title="添加附件"
        aria-label="添加附件"
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        className="add-attachment"
        disabled={uploading}
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}
      >
        <Plus />
      </button>
      {anchor &&
        createPortal(
          <Floating anchor={anchor} close={close}>
            <div
              className="attachment-menu"
              onBlur={(e) => {
                if (
                  e.relatedTarget instanceof Node &&
                  e.relatedTarget !== anchor &&
                  !e.currentTarget.contains(e.relatedTarget)
                )
                  close()
              }}
            >
              {!shortcuts?.discussion && (
                <button
                  title="引用文本文件"
                  autoFocus={!disabledForText}
                  disabled={disabledForText}
                  onClick={() => choose(true)}
                >
                  <FileText />
                  引用文本文件
                </button>
              )}
              <button
                title="添加图片"
                autoFocus={disabledForText || shortcuts?.discussion}
                onClick={() => choose(false)}
              >
                <ImagePlus />
                添加图片<kbd aria-hidden="true">{pasteShortcut}</kbd>
              </button>
              {shortcuts &&
                !disabledForText &&
                (shortcuts.assign || shortcuts.review || shortcuts.compare) && (
                  <>
                    <small>本轮协作 · 确认后发送</small>
                    {shortcuts.assign && (
                      <button
                        onClick={() => {
                          close()
                          shortcuts.assign?.()
                        }}
                      >
                        <UserCheck />
                        指定执行和复核
                      </button>
                    )}
                    {shortcuts.review && (
                      <button
                        title="先核对两位审查人，再分别发送同一份材料"
                        onClick={() => {
                          close()
                          shortcuts.review?.()
                        }}
                      >
                        <ScanEye />
                        两人独立审查
                      </button>
                    )}
                    {shortcuts.compare && (
                      <button onClick={prepare}>
                        <MessagesSquare />
                        {compareLabel(shortcuts.compare.length)}
                      </button>
                    )}
                  </>
                )}
            </div>
          </Floating>,
          document.body,
        )}
    </>
  )
  return { handlers, button, uploading, dragging }
}
