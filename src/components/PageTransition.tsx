import React from 'react';
import { motion, useReducedMotion } from 'motion/react';

interface PageTransitionProps {
  children: React.ReactNode;
  className?: string;
}

const EASE_OUT_EXPO: [number, number, number, number] = [0.22, 1, 0.36, 1];

/**
 * PageTransition
 * Reusable route-level Motion wrapper used inside AnimatePresence.
 * - Enter: 300ms, slight upward settle (10px -> 0), opacity 0 -> 1
 * - Exit: 200ms, slight upward drift (0 -> -8px), opacity 1 -> 0
 * - Respects prefers-reduced-motion automatically.
 */
export const PageTransition: React.FC<PageTransitionProps> = ({
  children,
  className = 'flex-1 flex flex-col',
}) => {
  const shouldReduceMotion = useReducedMotion();

  if (shouldReduceMotion) {
    return (
      <motion.div
        className={className}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1, transition: { duration: 0.12 } }}
        exit={{ opacity: 0, transition: { duration: 0.08 } }}
      >
        {children}
      </motion.div>
    );
  }

  return (
    <motion.div
      className={className}
      initial={{ opacity: 0, y: 10 }}
      animate={{
        opacity: 1,
        y: 0,
        transition: { duration: 0.3, ease: EASE_OUT_EXPO },
      }}
      exit={{
        opacity: 0,
        y: -8,
        transition: { duration: 0.2, ease: EASE_OUT_EXPO },
      }}
    >
      {children}
    </motion.div>
  );
};
