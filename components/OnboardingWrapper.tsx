'use client';

import { useState, useEffect } from 'react';
import type { VaultSummary } from '@/lib/db/queries';
import { OnboardingFlow } from './OnboardingFlow';

const ONBOARDING_DISMISSED_KEY = 'keepsafe_onboarding_dismissed';

interface OnboardingWrapperProps {
  summary: VaultSummary;
}

/**
 * Client component that shows the onboarding flow when the vault is empty
 * and the user hasn't dismissed it.
 */
export function OnboardingWrapper({ summary }: OnboardingWrapperProps) {
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    const dismissed = localStorage.getItem(ONBOARDING_DISMISSED_KEY);
    // Show onboarding if vault is empty and not dismissed
    if (summary.receipts === 0 && dismissed !== 'true') {
      setShowOnboarding(true);
    }
  }, [summary.receipts]);

  // Don't render anything until mounted to avoid hydration mismatch
  if (!mounted) {
    return null;
  }

  if (!showOnboarding) {
    return null;
  }

  return (
    <OnboardingFlow
      onComplete={() => {
        setShowOnboarding(false);
      }}
      onDismiss={() => {
        localStorage.setItem(ONBOARDING_DISMISSED_KEY, 'true');
        setShowOnboarding(false);
      }}
    />
  );
}
