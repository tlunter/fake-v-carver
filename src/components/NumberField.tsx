import { useEffect, useState } from 'react'

interface NumberFieldProps {
  value: number
  onCommit: (v: number) => void
  className?: string
  'aria-label'?: string
}

/** Number input that keeps its own text while focused so partial input like "0." isn't clobbered. */
export function NumberField({ value, onCommit, className, ...rest }: NumberFieldProps) {
  const [text, setText] = useState(String(value))
  const [focused, setFocused] = useState(false)

  useEffect(() => {
    if (!focused) setText(String(value))
  }, [value, focused])

  return (
    <input
      type="number"
      min="0"
      step="any"
      value={text}
      aria-label={rest['aria-label']}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onChange={e => {
        setText(e.target.value)
        const v = parseFloat(e.target.value)
        if (Number.isFinite(v) && v > 0) onCommit(v)
      }}
      className={className}
    />
  )
}
