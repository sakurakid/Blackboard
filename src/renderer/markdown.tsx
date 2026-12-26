import Markdown, { type Components } from 'react-markdown'
import gfm from 'remark-gfm'
import { outputTarget, outputLinks } from './output-links'

export function Formatted({
  text,
  components,
  formula,
}: {
  text: string
  components: Components
  formula?: typeof import('./math')
}) {
  return (
    <Markdown
      skipHtml
      urlTransform={outputTarget}
      remarkPlugins={formula ? [gfm, formula.math] : [gfm]}
      rehypePlugins={
        formula
          ? [
              [
                formula.katex,
                {
                  trust: false,
                  output: 'mathml',
                  strict: 'ignore',
                  maxSize: 16,
                  maxExpand: 300,
                },
              ],
              outputLinks,
            ]
          : [outputLinks]
      }
      components={components}
    >
      {text}
    </Markdown>
  )
}
