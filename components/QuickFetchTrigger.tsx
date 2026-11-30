'use client';

import { useEffect, useState } from 'react';
import { Button } from 'open-glass-ui';
import { Search } from 'lucide-react';
import { QuickFetchModal } from './QuickFetchModal';

/**
 * Quick Fetch trigger button and global keyboard shortcut (Cmd+K / Ctrl+K).
 * Opens the Quick Fetch modal for instant document search and copy/download.
 */
export function QuickFetchTrigger() {
  const [showModal, setShowModal] = useState(false);

  useEffect(() => {
    function handleKeyDown(event: globalThis.KeyboardEvent): void {
      // Cmd+K (Mac) or Ctrl+K (Windows/Linux)
      if ((event.metaKey || event.ctrlKey) && event.key === 'k') {
        event.preventDefault();
        setShowModal(true);
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  return (
    <>
      <Button
        type="button"
        variant="quiet"
        onClick={() => setShowModal(true)}
        className="!text-xs"
        aria-keyshortcuts="Control+K Meta+K"
        title="Quick Fetch (⌘K / Ctrl+K)"
      >
        <Search aria-hidden="true" className="h-4 w-4" />
        Quick Fetch
      </Button>
      {showModal && <QuickFetchModal onClose={() => setShowModal(false)} />}
    </>
  );
}
