import type { ComponentType, ReactNode } from 'react';
export const motion: Record<string, ComponentType<Record<string, unknown> & { children?: ReactNode }>>;
export function AnimatePresence(props: { children?: ReactNode }): ReactNode;
