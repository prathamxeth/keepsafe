'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState, type DragEvent } from 'react';
import { Button, Glass } from 'open-glass-ui';
import { motion } from 'motion/react';
import { CircleCheck, CircleX, CloudUpload, Copy, LoaderCircle, TriangleAlert, type LucideIcon } from 'lucide-react';
import { apiFetch } from '@/lib/client/apiFetch';
import { ingestReasonLabel } from './labels';

type Status = 'created' | 'needs_review' | 'duplicate' | 'rejected' | 'failed';

type UploadStage = 'uploading' | 'extracting' | 'saved' | null;

interface FileResult {
  filename: string;
  status: Status;
  receiptId: number | null;
  reasons: string[];
}

/** Matches MAX_INGEST_BYTES on the server, so an oversized file is refused before it is sent. */
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const ACCEPT = '.pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg';

const MotionRow = motion.div as unknown as React.ComponentType<Record<string, unknown>>;

const STATUS: Readonly<Record<Status, { label: string; icon: LucideIcon; className: string }>> = {
  created: { label: 'Added', icon: CircleCheck, className: 'text-[#0A6B47]' },
  needs_review: { label: 'Added, needs a quick look', icon: TriangleAlert, className: 'text-[#8F5400]' },
  duplicate: { label: 'Already in your vault', icon: Copy, className: 'text-[#334A66]' },
  rejected: { label: 'Not added', icon: CircleX, className: 'text-[#C42B45]' },
  failed: { label: 'Could not be read', icon: CircleX, className: 'text-[#C42B45]' },
};

function isFileResult(value: unknown): value is FileResult {
  const v = value as FileResult;
  return (
    typeof v === 'object' &&
    v !== null &&
    typeof v.filename === 'string' &&
    Object.prototype.hasOwnProperty.call(STATUS, v.status) &&
    Array.isArray(v.reasons)
  );
}

/** Drag-and-drop and file-picker upload to POST /api/ingest/upload, with one result per file. */
export function DropZone() {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<UploadStage>(null);
  const [results, setResults] = useState<FileResult[]>([]);
  const [error, setError] = useState<string | null>(null);

  async function upload(files: File[]): Promise<void> {
    if (files.length === 0 || busy) return;
    setError(null);
    const toSend = files.filter((f) => f.size <= MAX_UPLOAD_BYTES);
    const local = (f: File): FileResult => ({ filename: f.name, status: 'rejected', receiptId: null, reasons: ['file_too_large'] });
    if (toSend.length === 0) {
      setResults(files.map(local));
      return;
    }
    setBusy(true);
    setStage('uploading');
    try {
      const form = new FormData();
      for (const f of toSend) form.append('files', f, f.name);
      // The server extracts while this request is in flight. Showing the second stage after a
      // short upload window gives people useful progress without pretending the server streamed it.
      const extractionTimer = window.setTimeout(() => setStage('extracting'), 350);
      const res = await apiFetch('/api/ingest/upload', { method: 'POST', body: form });
      window.clearTimeout(extractionTimer);
      setStage('extracting');
      const body = (await res.json().catch(() => null)) as { results?: unknown } | null;
      const server = Array.isArray(body?.results) ? body.results.filter(isFileResult) : null;
      if (server === null || server.length !== toSend.length) {
        setError(res.status === 413 ? 'That upload is too large.' : 'The upload could not be processed.');
        return;
      }
      // Server results come back in request order; put the locally refused files back in place.
      let next = 0;
      setResults(files.map((f) => (f.size > MAX_UPLOAD_BYTES ? local(f) : server[next++])));
      setStage(server.some((r) => r.status === 'created' || r.status === 'needs_review') ? 'saved' : null);
      if (server.some((r) => r.status === 'created' || r.status === 'needs_review')) router.refresh();
    } catch {
      setStage(null);
      setError('Could not reach the vault. Is KeepSafe still running?');
    } finally {
      setBusy(false);
      window.setTimeout(() => setStage(null), 1800);
    }
  }

  function onDragEnter(event: DragEvent<HTMLDivElement>): void {
    event.preventDefault();
    dragDepth.current += 1;
    setDragging(true);
  }
  function onDragLeave(event: DragEvent<HTMLDivElement>): void {
    event.preventDefault();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragging(false);
  }
  function onDragOver(event: DragEvent<HTMLDivElement>): void {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }
  function onDrop(event: DragEvent<HTMLDivElement>): void {
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    void upload(Array.from(event.dataTransfer.files));
  }

  return (
    <div className="space-y-3">
      <Glass
        onDragEnter={onDragEnter}
        onDragLeave={onDragLeave}
        onDragOver={onDragOver}
        onDrop={onDrop}
        className={`flex flex-col items-center gap-2 !rounded-xl !border-2 !border-dashed px-4 py-6 text-center !shadow-none transition-all duration-200 ${
          dragging ? '!border-[#3B74B4] !bg-[#3B74B4]/10 scale-[1.01]' : '!border-[#9BA4B2]/70 !bg-white/45'
        }`}
      >
        {busy ? (
          <LoaderCircle aria-hidden="true" className="h-7 w-7 animate-spin text-[#2F639D]" />
        ) : (
          <CloudUpload aria-hidden="true" className={`h-7 w-7 ${dragging ? 'text-[#2F639D]' : 'text-[#5B6E87]'}`} />
        )}
        <p className="text-sm text-[#334A66]">
          {busy ? (
            'Reading your files…'
          ) : (
            <>
              Drop a PDF or photo here, or{' '}
              <button
                type="button"
                onClick={() => input.current?.click()}
                className="rounded font-medium text-[#2F639D] underline underline-offset-4 hover:text-[#255387]"
              >
                choose a file
              </button>
            </>
          )}
        </p>
        {(busy || stage !== null) && (
          <div className="flex flex-wrap items-center justify-center gap-1.5" aria-live="polite">
            <span className={`chip !text-[10px] ${stage === 'uploading' ? 'border-[#3B74B4]/45 bg-[#3B74B4]/10 text-[#255387]' : 'border-[#9BA4B2]/45 bg-white/55 text-[#5B6E87]'}`}>
              {stage === 'uploading' && <LoaderCircle aria-hidden="true" className="h-3 w-3 animate-spin" />}
              Uploading…
            </span>
            <span className={`chip !text-[10px] ${stage === 'extracting' ? 'border-[#3B74B4]/45 bg-[#3B74B4]/10 text-[#255387]' : 'border-[#9BA4B2]/45 bg-white/55 text-[#5B6E87]'}`}>
              {stage === 'extracting' && <LoaderCircle aria-hidden="true" className="h-3 w-3 animate-spin" />}
              Extracting receipt…
            </span>
            <span className={`chip !text-[10px] ${stage === 'saved' ? 'border-[#0E8A5B]/35 bg-[#0E8A5B]/10 text-[#0A6B47]' : 'border-[#9BA4B2]/45 bg-white/55 text-[#5B6E87]'}`}>
              Saved to vault
            </span>
          </div>
        )}
        {busy && (
          <span aria-hidden="true" className="block h-1 w-32 overflow-hidden rounded-full bg-[#0F1E33]/10">
            <span className="block h-full w-1/3 animate-pulse rounded-full bg-[#3B74B4]" />
          </span>
        )}
        <input
          ref={input}
          type="file"
          accept={ACCEPT}
          multiple
          hidden
          onChange={(event) => {
            const files = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = ''; // so the same file can be chosen again
            void upload(files);
          }}
        />
      </Glass>

      <div aria-live="polite" className="space-y-1.5">
        {error !== null && <p className="text-sm text-[#C42B45]">{error}</p>}
        {results.map((r, i) => {
          const s = STATUS[r.status];
          const reason = r.status === 'created' || r.status === 'duplicate' ? undefined : r.reasons[0];
          return (
            <MotionRow
              key={`${r.filename}-${i}`}
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ type: 'spring', stiffness: 380, damping: 30 }}
              className="flex items-start gap-2 rounded-lg border border-[#9BA4B2]/45 bg-white/60 px-3 py-2 text-xs"
            >
              <s.icon aria-hidden="true" className={`mt-0.5 h-4 w-4 shrink-0 ${s.className}`} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[#172B46]">{r.filename}</p>
                <p className={s.className}>
                  {s.label}
                  {reason !== undefined && <span className="text-[#4E6784]">: {ingestReasonLabel(reason)}</span>}
                </p>
              </div>
              {r.receiptId !== null && (
                <Link href={`/?receipt=${r.receiptId}`} scroll={false} className="shrink-0 font-medium text-[#2F639D] hover:text-[#255387]">
                  View
                </Link>
              )}
            </MotionRow>
          );
        })}
      </div>
    </div>
  );
}
