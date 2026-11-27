'use client';
const React = require('react');
const motion = new Proxy({}, { get: (_, tag) => React.forwardRef(({ children, initial, animate, exit, transition, whileHover, whileTap, layout, ...props }, ref) => React.createElement(tag, { ...props, ref, children, 'data-motion': String(tag) })) });
const AnimatePresence = ({ children }) => React.createElement(React.Fragment, null, children);
module.exports = { motion, AnimatePresence };
