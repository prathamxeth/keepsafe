'use client';

import { createPortal } from 'react-dom';
import { useCallback, useEffect, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import { Button, Glass, Input } from 'open-glass-ui';
import { Copy, Download, FileKey, LoaderCircle, Search, X } from 'lucide-react';
import { listVaultDocuments, type ListedDocument, downloadVaultDocument, revealVaultDocument } from './vaultDocuments';
import { vaultSession } from '@/lib/security/vaultSession';
import { displayDocumentTitle, displayMaskedIdentifier } from './PersonalVault';
import { DOC_TYPE_LABELS } from '@/lib/documents/types';
import { matchDocumentQuery } from '@/lib/documents/quickFetch';

interface QuickFetchModalProps {
  onClose: () => void;
}

/**
 * Global Quick-Fetch Spotlight Modal.
 * Triggered via Cmd+K / Ctrl+K or a "Quick Fetch" pill in the header.
 * Lists saved IDs and documents with instant fuzzy search and one-tap Copy Number / Download actions.
 */
export function QuickFetchModal({ onClose }: QuickFetchModalProps) {
  const [documents, setDocuments] = useState<ListedDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busyDocId, setBusyDocId] = useState<number | null>(null);
  const [portalRoot, setPortalRoot] = useState<HTMLElement | null>(null);

  useEffect(() => {
    setPortalRoot(document.body);
  }, []);

  useEffect(() => {
    const closeOnEscape = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [onClose]);

  const loadDocuments = useCallback(async () => {
    if (!vaultSession.isUnlocked()) {
      setError('Vault is locked. Unlock to fetch documents.');
      setLoading(false);
      return;
    }

    try {
      const { documents: docs } = await listVaultDocuments();
      setDocuments(docs);
      setError(null);
    } catch {
      setError('Could not load documents. Is KeepSafe running?');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDocuments();
  }, [loadDocuments]);

  // Filter documents based on search query
  const filteredDocs = searchQuery.trim() === '' 
    ? documents 
    : documents.filter((doc) => {
        const query = searchQuery.toLowerCase();
        const title = displayDocumentTitle(doc.title).toLowerCase();
        const docType = DOC_TYPE_LABELS[doc.doc_type].toLowerCase();
        const masked = displayMaskedIdentifier(doc.identifier_masked)?.toLowerCase() ?? '';
        return title.includes(query) || docType.includes(query) || masked.includes(query) || doc.holder_name?.toLowerCase().includes(query);
      });

  // Highlight best match if search query looks like a fetch intent
  const bestMatch = searchQuery.trim() !== '' ? matchDocumentQuery(searchQuery, filteredDocs) : null;

  async function copyIdentifier(doc: ListedDocument): Promise<void> {
    setBusyDocId(doc.id);
    setError(null);
    try {
      const details = await revealVaultDocument(doc, {
        passphrase: vaultSession.getPassphrase(),
        dek: vaultSession.getDek(),
      });
      
      const identifier = details.identifier;
      if (identifier === null) {
        setError('ID number could not be read from this document.');
        return;
      }

      await navigator.clipboard.writeText(identifier);
      vaultSession.touch();
    } catch {
      setError('Could not copy ID number.');
    } finally {
      setBusyDocId(null);
    }
  }

  async function downloadDocument(doc: ListedDocument): Promise<void> {
    setBusyDocId(doc.id);
    setError(null);
    try {
      const file = await downloadVaultDocument(doc, {
        passphrase: vaultSession.getPassphrase(),
        dek: vaultSession.getDek(),
      });
      
      const url = URL.createObjectURL(new Blob([file.bytes as unknown as BlobPart], { type: file.mime }));
      const a = document.createElement('a');
      a.href = url;
      a.download = file.fileName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      vaultSession.touch();
    } catch {
      setError('Could not download document.');
    } finally {
      setBusyDocId(null);
    }
  }

  function handleSearchChange(e: ChangeEvent<HTMLInputElement>): void {
    setSearchQuery(e.target.value);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>): void {
    if (e.key === 'Escape') {
      onClose();
    }
  }

  return portalRoot === null
    ? null
    : createPortal(
        <div className="fixed inset-0 z-[9999] flex items-start justify-center bg-[#0F1E33]/60 pt-[15vh]" onClick={onClose}>
          <Glass
            className="panel relative z-[10000] mx-4 w-full max-w-2xl space-y-4 p-6"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-labelledby="quickfetch-title"
            aria-modal="true"
          >
          <div className="flex items-center justify-between">
            <h2 id="quickfetch-title" className="panel-title">
              <FileKey aria-hidden="true" className="h-5 w-5 text-[#2F639D]" />
              Quick Fetch
            </h2>
            <Button type="button" variant="quiet" onClick={onClose} aria-label="Close">
              <X aria-hidden="true" className="h-5 w-5" />
            </Button>
          </div>

          <div className="relative">
            <Search aria-hidden="true" className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#5B6E87]" />
            <Input
              type="text"
              value={searchQuery}
              onChange={handleSearchChange}
              onKeyDown={handleKeyDown}
              placeholder="Search documents: pan, aadhaar, passport, or any title..."
              autoFocus
              className="!w-full !rounded-xl !py-2.5 !pl-10 !text-sm"
            />
          </div>

          {error !== null && (
            <p role="alert" className="text-sm text-[#C42B45]">
              {error}
            </p>
          )}

          <div className="max-h-[50vh] space-y-2 overflow-y-auto">
            {loading ? (
              <div className="flex items-center justify-center gap-2 py-8 text-sm text-[#5B6E87]">
                <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" />
                Loading documents...
              </div>
            ) : filteredDocs.length === 0 ? (
              <p className="py-8 text-center text-sm text-[#5B6E87]">
                {searchQuery.trim() === '' ? 'No documents in vault.' : 'No documents match your search.'}
              </p>
            ) : (
              <ul className="space-y-2">
                {filteredDocs.map((doc) => {
                  const isBestMatch = bestMatch?.id === doc.id;
                  return (
                    <li key={doc.id}>
                      <Glass
                        className={`panel flex items-center justify-between gap-3 p-3 ${isBestMatch ? '!border-[#2F639D] !bg-[#2F639D]/5' : ''}`}
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-semibold text-[#0F1E33]">
                            {displayDocumentTitle(doc.title)}
                          </p>
                          <p className="truncate text-xs text-[#5B6E87]">
                            {DOC_TYPE_LABELS[doc.doc_type]}
                            {displayMaskedIdentifier(doc.identifier_masked) !== null && (
                              <span className="ml-2 tabular-nums">{displayMaskedIdentifier(doc.identifier_masked)}</span>
                            )}
                          </p>
                        </div>
                        <div className="flex shrink-0 gap-1.5">
                          <Button
                            type="button"
                            variant="quiet"
                            onClick={() => void copyIdentifier(doc)}
                            disabled={busyDocId !== null}
                            aria-label="Copy ID number"
                            title="Copy ID number"
                            className="!px-2.5 !py-1.5"
                          >
                            {busyDocId === doc.id ? (
                              <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" />
                            ) : (
                              <Copy aria-hidden="true" className="h-4 w-4" />
                            )}
                          </Button>
                          <Button
                            type="button"
                            variant="quiet"
                            onClick={() => void downloadDocument(doc)}
                            disabled={busyDocId !== null}
                            aria-label="Download document"
                            title="Download document"
                            className="!px-2.5 !py-1.5"
                          >
                            <Download aria-hidden="true" className="h-4 w-4" />
                          </Button>
                        </div>
                      </Glass>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <p className="text-xs text-[#5B6E87]">
            Press <kbd className="rounded bg-white/60 px-1.5 py-0.5 font-mono text-[0.65rem]">Esc</kbd> to close
          </p>
          </Glass>
        </div>,
        portalRoot,
      );
}
