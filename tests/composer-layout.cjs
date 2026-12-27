const assert = require('node:assert/strict')

// Only the display name is made unusually long. Test the actual combinations
// of review, access and recipients produced by the application.
module.exports = async function verifyComposer(p) {
  const values = await p.evaluate(() => {
    const el = (s) => document.querySelector(s)
    const model = el('.tools .model span')
    const option = el('.access-select').selectedOptions[0]
    const original = [...model.childNodes]
    try {
      model.textContent = 'Gemini Advanced Thinking · 超长推理版模型名称'
      const rect = (s) => el(s).getBoundingClientRect()
      const review = el('.tools .send-review, .tools .review-wait')?.getBoundingClientRect()
      const send = rect('.send')
      const permission = rect('.access-select')
      const tools = el('.tools')
      const label = model.getBoundingClientRect()
      const style = getComputedStyle(el('.access-select'))
      const context = document.createElement('canvas').getContext('2d')
      context.font = style.fontSize + ' ' + style.fontFamily
      const text = context.measureText(option.textContent).width
      const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
      return {
        availableReview: Boolean(el('.tools .send-review')),
        mode: option.textContent,
        available: tools.clientWidth,
        occupied: tools.scrollWidth,
        modeText: el('.agency').innerText,
        context: rect('.context-size span').width,
        review:
          review &&
          getComputedStyle(el('.tools .send-review, .tools .review-wait')).borderLeftWidth,
        sameLine:
          (!review || Math.abs(review.y - send.y) < 2) && Math.abs(label.y - send.y) < 10,
        // Fractional DPI can report a 16px gap as 15.999996px.
        gap: review ? Number((send.left - review.right).toFixed(3)) : null,
        model: label.width,
        permission: permission.width + 1 >= text + padding,
        visible: ['.add-attachment', '.model', '.send', '.agency', '.context-size'].every(
          (s) => rect(s).width >= 31.99 && rect(s).height >= 31.99,
        ),
        ordered:
          rect('.add-attachment').right <= rect('.model').left + 0.01 &&
          rect('.model').right <= permission.left + 0.01 &&
          permission.right <= rect('.agency').left + 0.01 &&
          rect('.agency').right <= rect('.context-size').left + 0.01 &&
          rect('.context-size').right <= (review || send).left + 0.01,
      }
    } finally {
      model.replaceChildren(...original)
    }
  })
  console.log('Long toolbar labels', JSON.stringify(values))
  assert(values.occupied <= values.available + 1 && values.sameLine && values.ordered)
  assert.match(values.modeText, /^(自动协作|协作|仅当前模型|单模型)$/)
  if (values.review) assert(values.context > 0 && values.modeText !== '协作')
  if (values.available >= 700)
    assert(values.context > 0 && /自动协作|仅当前模型/.test(values.modeText))
  assert(values.gap === null || (values.gap === 16 && values.review === '0px'))
  assert(
    values.model >= (values.availableReview ? 66 : 56) && values.permission && values.visible,
  )
}
