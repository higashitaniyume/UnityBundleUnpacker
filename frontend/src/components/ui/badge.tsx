import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold transition-colors whitespace-nowrap',
  {
    variants: {
      variant: {
        default: 'border-primary/35 bg-primary/12 text-primary',
        secondary: 'border-border bg-secondary text-muted-foreground',
        success: 'border-emerald-500/35 bg-emerald-500/12 text-emerald-600 dark:text-emerald-400',
        warning: 'border-amber-500/40 bg-amber-500/12 text-amber-700 dark:text-amber-400',
        destructive: 'border-destructive/40 bg-destructive/12 text-destructive',
      },
    },
    defaultVariants: {
      variant: 'secondary',
    },
  }
);

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}
