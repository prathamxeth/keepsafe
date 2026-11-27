'use client';

const React = require('react');

function cx(...values) {
  return values.filter(Boolean).join(' ');
}

const GlassSystemProvider = ({ children, theme = 'light', className, ...props }) =>
  React.createElement('div', { ...props, 'data-ogui-theme': theme, className: cx('ogui-system', className) }, children);

const Glass = React.forwardRef(function Glass({ children, className, as: Tag = 'div', ...props }, ref) {
  return React.createElement(Tag, { ...props, ref, className: cx('ogui-glass', className) }, children);
});

const Button = React.forwardRef(function Button({ children, className, variant = 'default', as: Tag = 'button', ...props }, ref) {
  return React.createElement(Tag, { ...props, ref, className: cx('ogui-button', `ogui-button-${variant}`, className) }, children);
});

const Toolbar = React.forwardRef(function Toolbar({ children, className, ...props }, ref) {
  return React.createElement('div', { ...props, ref, role: props.role || 'toolbar', className: cx('ogui-toolbar', className) }, children);
});

const Badge = React.forwardRef(function Badge({ children, className, tone = 'neutral', ...props }, ref) {
  return React.createElement('span', { ...props, ref, className: cx('ogui-badge', `ogui-badge-${tone}`, className) }, children);
});

const Input = React.forwardRef(function Input({ className, ...props }, ref) {
  return React.createElement('input', { ...props, ref, className: cx('ogui-input', className) });
});

const Dialog = React.forwardRef(function Dialog({ children, open = true, className, ...props }, ref) {
  if (!open) return null;
  return React.createElement('div', { ...props, ref, role: props.role || 'dialog', className: cx('ogui-dialog', className) }, children);
});

const Sheet = React.forwardRef(function Sheet({ children, open = true, side = 'right', className, ...props }, ref) {
  if (!open) return null;
  return React.createElement('aside', { ...props, ref, 'data-side': side, className: cx('ogui-sheet', `ogui-sheet-${side}`, className) }, children);
});

module.exports = { GlassSystemProvider, Glass, Button, Toolbar, Badge, Input, Dialog, Sheet };
