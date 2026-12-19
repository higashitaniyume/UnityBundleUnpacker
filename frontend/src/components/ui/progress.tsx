import * as React from 'react';
import { cn } from '@/lib/utils';

export interface NativeProgressProps extends React.ProgressHTMLAttributes<HTMLProgressElement> {}

export function NativeProgress({ className, ...props }: NativeProgressProps) {
  return <progress className={cn('ubu-progress', className)} {...props} />;
}
