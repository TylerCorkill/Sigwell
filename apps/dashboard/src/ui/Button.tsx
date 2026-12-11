import { Button as AriaButton, type ButtonProps as AriaButtonProps } from 'react-aria-components'

export type ButtonVariant = 'primary' | 'secondary' | 'danger'

const VARIANT: Record<ButtonVariant, string> = {
  // accent-ink, not accent: white on #257de0 is 4.1:1, under WCAG AA's 4.5:1.
  primary: 'bg-accent-ink text-white border border-accent-ink',
  secondary: 'bg-surface text-ink border border-line',
  danger: 'bg-surface text-bad border border-bad',
}

export interface ButtonProps extends Omit<AriaButtonProps, 'className'> {
  variant?: ButtonVariant
  className?: string
}

export function Button({ variant = 'secondary', className = '', ...props }: ButtonProps) {
  return (
    <AriaButton
      {...props}
      className={`inline-flex min-h-10 cursor-pointer items-center justify-center rounded-[9px] px-3.5 text-sm font-semibold pressed:opacity-80 disabled:cursor-default disabled:opacity-50 ${VARIANT[variant]} ${className}`}
    />
  )
}
