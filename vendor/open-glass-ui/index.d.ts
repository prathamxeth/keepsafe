import type { ComponentPropsWithoutRef, ElementType, ReactNode, Ref } from 'react';

export interface GlassSystemProviderProps {
  children?: ReactNode;
  /** `light` for the sky glass palette, `adaptive` to follow the host colour scheme. */
  theme?: 'light' | 'dark' | 'adaptive';
  className?: string;
}
export function GlassSystemProvider(props: GlassSystemProviderProps): ReactNode;

/** Extra props of the element or component passed as `as`, so polymorphic use stays typed. */
type AsProps<T extends ElementType> = Omit<ComponentPropsWithoutRef<T>, 'as' | 'className' | 'children'>;

export type GlassProps<T extends ElementType = 'div'> = {
  as?: T;
  className?: string;
  children?: ReactNode;
  ref?: Ref<HTMLElement>;
} & AsProps<T>;
export function Glass<T extends ElementType = 'div'>(props: GlassProps<T>): ReactNode;

export type ButtonProps<T extends ElementType = 'button'> = {
  as?: T;
  variant?: 'default' | 'primary' | 'quiet' | 'ghost';
  className?: string;
  children?: ReactNode;
  ref?: Ref<HTMLElement>;
} & AsProps<T>;
export function Button<T extends ElementType = 'button'>(props: ButtonProps<T>): ReactNode;

export const Toolbar: (props: ComponentPropsWithoutRef<'div'> & { ref?: Ref<HTMLElement> }) => ReactNode;
export const Badge: (props: ComponentPropsWithoutRef<'span'> & { tone?: string; ref?: Ref<HTMLElement> }) => ReactNode;
export const Input: (props: ComponentPropsWithoutRef<'input'> & { ref?: Ref<HTMLInputElement> }) => ReactNode;
export const Dialog: (props: ComponentPropsWithoutRef<'div'> & { open?: boolean; ref?: Ref<HTMLElement> }) => ReactNode;
export const Sheet: (
  props: ComponentPropsWithoutRef<'aside'> & { open?: boolean; side?: 'left' | 'right' | 'top' | 'bottom'; ref?: Ref<HTMLElement> },
) => ReactNode;
