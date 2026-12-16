interface CheckboxProps {
  checked: boolean
  onChange: (checked: boolean) => void
  indeterminate?: boolean
  disabled?: boolean
  title?: string
  'aria-label'?: string
}

/** Styled checkbox: a visually hidden native input drives a custom box, so keyboard and a11y behavior is preserved. */
export function Checkbox({ checked, onChange, indeterminate = false, disabled = false, title, ...rest }: CheckboxProps) {
  const active = checked || indeterminate
  const showCheck = checked && !indeterminate
  return (
    <label
      title={title}
      className={`relative inline-flex flex-shrink-0 ${disabled ? 'cursor-not-allowed' : 'cursor-pointer'}`}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={e => onChange(e.target.checked)}
        ref={el => { if (el) el.indeterminate = indeterminate }}
        aria-label={rest['aria-label']}
        className="peer sr-only"
      />
      <span
        className={[
          'relative flex items-center justify-center w-4 h-4 rounded-[5px] border transition-all duration-150',
          'peer-focus-visible:ring-2 peer-focus-visible:ring-blue-400/60 peer-focus-visible:ring-offset-1 peer-focus-visible:ring-offset-neutral-950',
          active
            ? 'bg-blue-500 border-blue-500 shadow-[0_0_0_3px_rgba(59,130,246,0.15)]'
            : 'bg-neutral-900 border-neutral-600 hover:border-neutral-400',
          disabled ? 'opacity-35' : '',
        ].join(' ')}
      >
        <svg
          viewBox="0 0 12 12"
          className="absolute w-3 h-3 text-white"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          {/* Each glyph fades on its own, so swapping states never flashes the other icon */}
          <path
            d="M2.5 6.5 5 9l4.5-5.5"
            className={`transition-all duration-150 origin-center ${showCheck ? 'opacity-100' : 'opacity-0'}`}
          />
          <path
            d="M3 6h6"
            className={`transition-all duration-150 origin-center ${indeterminate ? 'opacity-100' : 'opacity-0'}`}
          />
        </svg>
      </span>
    </label>
  )
}
