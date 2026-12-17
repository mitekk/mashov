'use client';

import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AttachmentError, ATTACHMENT_TIMEOUT_CODE } from '@/lib/attachment-errors';
import {
  charsetFromContentType,
  mimeFromExtension,
  previewKindFor,
  resolveMimeType,
  type PreviewKind,
} from '@/lib/mime';

/**
 * Just above the proxy's own attachment budget (PROXY_ATTACHMENT_TIMEOUT_MS,
 * default 45s) — so a hung route still terminates in the UI with a message of
 * ours instead of spinning forever, but a request the proxy would have
 * answered is never cut off from this side.
 */
const ATTACHMENT_FETCH_TIMEOUT_MS = 48_000;

/** Beyond this, a text preview is truncated rather than handed to the DOM
 * whole: a multi-megabyte CSV would otherwise jank the main thread. */
export const TEXT_PREVIEW_LIMIT_BYTES = 512 * 1024;

interface FetchedAttachment {
  blob: Blob;
  contentType: string | null;
}

export interface UseAttachmentBlobResult {
  /** The bytes, re-typed to the resolved MIME type (see below). */
  blob: Blob | undefined;
  /** Resolved type — header when informative, filename extension otherwise. */
  mimeType: string;
  previewKind: PreviewKind;
  /** Live object URL for the current blob, or `null` while there is none.
   * Owned by this hook: revoked when the blob changes or the hook unmounts. */
  objectUrl: string | null;
  /** Decoded text, for `previewKind === 'text'` only. */
  text: string | null;
  isTextTruncated: boolean;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => void;
}

/** Fires the derived signal when either input signal aborts. Hand-rolled
 * rather than `AbortSignal.any`, which is too new to rely on here. */
function combineSignals(signals: AbortSignal[]): AbortSignal {
  const controller = new AbortController();

  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      return controller.signal;
    }
    signal.addEventListener('abort', () => controller.abort(signal.reason), {
      once: true,
    });
  }

  return controller.signal;
}

/** Build a typed error from a non-OK response, reading the
 * `{ error: { code, message } }` envelope when the body is JSON. */
async function toAttachmentError(response: Response): Promise<AttachmentError> {
  let code = `HTTP_${response.status}`;

  if ((response.headers.get('content-type') ?? '').includes('application/json')) {
    try {
      const body = (await response.json()) as {
        error?: { code?: unknown; message?: unknown };
      };
      if (typeof body?.error?.code === 'string' && body.error.code.length > 0) {
        code = body.error.code;
      }
    } catch {
      // Body was labelled JSON but isn't; the status-derived code stands.
    }
  }

  return new AttachmentError(response.status, code);
}

async function fetchAttachment(
  href: string,
  signal: AbortSignal,
): Promise<FetchedAttachment> {
  let response: Response;
  try {
    response = await fetch(href, {
      credentials: 'same-origin',
      signal: combineSignals([signal, AbortSignal.timeout(ATTACHMENT_FETCH_TIMEOUT_MS)]),
    });
  } catch {
    // Timeout, abort or transport failure — nothing ever came back.
    throw new AttachmentError(0, ATTACHMENT_TIMEOUT_CODE);
  }

  if (!response.ok) {
    throw await toAttachmentError(response);
  }

  const contentType = response.headers.get('content-type');

  let blob: Blob;
  try {
    blob = await response.blob();
  } catch {
    throw new AttachmentError(0, ATTACHMENT_TIMEOUT_CODE);
  }

  return { blob, contentType };
}

/**
 * Decode text bytes using the charset the server declared, falling back to
 * UTF-8. `Blob.text()` is always UTF-8, which mangles the windows-1255 files
 * Israeli schools commonly attach.
 */
async function decodeText(blob: Blob, charset: string | null): Promise<string> {
  if (!charset || charset === 'utf-8' || charset === 'utf8') {
    return blob.text();
  }

  try {
    const decoder = new TextDecoder(charset);
    return decoder.decode(await blob.arrayBuffer());
  } catch {
    // Unknown label — TextDecoder throws on construction. UTF-8 is the only
    // other guess we have.
    return blob.text();
  }
}

/**
 * Whether a file is worth fetching at all.
 *
 * When the filename extension is one we recognize *and* it names a type that
 * can never render inline (Word, Excel, archives), there is nothing the bytes
 * could change: the viewer would show the "cannot display" card either way.
 * Skipping the fetch spares a parent on mobile data a full transfer to be told
 * exactly that.
 *
 * An unrecognized or absent extension still fetches, because then the response
 * header is the only thing that can identify the file.
 */
function shouldFetch(fileName: string): boolean {
  const extensionMime = mimeFromExtension(fileName);
  if (!extensionMime) return true;
  return previewKindFor(extensionMime, fileName) !== 'unsupported';
}

/**
 * Fetch one attachment as a `Blob` and keep a live object URL for it.
 *
 * Why a blob rather than pointing `<img>`/`<iframe>` at the URL: the backend
 * sends `Content-Disposition: attachment`, which an iframe would honour by
 * downloading; the client is never told a file's MIME type in its payload, and
 * reading the response header gives us the real one; and one fetch then serves
 * preview, Download and Print alike.
 *
 * TanStack owns the fetch (so this does not become the raw `useEffect + fetch`
 * that `.claude/rules/frontend.md` bans for server state) and caches the
 * *blob*. The object URL is deliberately **not** cached: it is minted by an
 * effect keyed on blob identity and revoked on the way out, so next/prev
 * revokes the outgoing URL before minting the next one and an unmount —
 * Radix drops `Dialog.Content` on close — revokes the last.
 */
export function useAttachmentBlob(
  href: string,
  fileName: string,
  { enabled = true }: { enabled?: boolean } = {},
): UseAttachmentBlobResult {
  const query = useQuery<FetchedAttachment>({
    queryKey: ['attachment', href],
    queryFn: ({ signal }) => fetchAttachment(href, signal),
    enabled: enabled && href.length > 0 && shouldFetch(fileName),
    retry: 0,
    staleTime: Infinity,
    gcTime: 5 * 60_000,
  });

  const rawBlob = query.data?.blob;
  const contentType = query.data?.contentType;

  const mimeType = useMemo(
    () => resolveMimeType(contentType, fileName),
    [contentType, fileName],
  );
  const previewKind = useMemo(
    () => previewKindFor(mimeType, fileName),
    [mimeType, fileName],
  );

  /**
   * Re-typed to the *resolved* MIME type. This matters more than it looks: the
   * backend defaults the header to `application/octet-stream` whenever upstream
   * omits one, and a `blob:` URL of that type will not make the browser
   * instantiate its PDF viewer or decode an image — the iframe would come up
   * blank. Carrying the resolved type on the blob is what makes the
   * extension-derived fallback actually render.
   *
   * The copy is skipped when the type already matches, so the common case does
   * not pay for a second buffer.
   */
  const blob = useMemo(() => {
    if (!rawBlob) return undefined;
    if (rawBlob.type === mimeType) return rawBlob;
    return new Blob([rawBlob], { type: mimeType });
  }, [rawBlob, mimeType]);

  /**
   * The url is stored WITH the blob it was made from, and read back only when
   * that blob is still the current one.
   *
   * This pairing is the whole point. `previewKind` is a `useMemo` — it is
   * recomputed during the render that first sees a new file. The url is state
   * written from an effect, which runs after that render has already been
   * committed to the DOM. So a plain `string | null` here is stale for exactly
   * one commit whenever a file's bytes are available synchronously, which is
   * what TanStack does for a file already in the cache (`staleTime: Infinity`):
   * the attachment viewer's next/prev then commits one render carrying the NEW
   * file's kind and the OLD file's url.
   *
   * That is not a cosmetic flicker. `AttachmentPreview` renders
   * `<iframe src={objectUrl}>` for `previewKind === 'pdf'`, and an iframe
   * pointed at `.docx` bytes is not a blank frame — Chrome downloads it. The
   * reported symptom was a Word file saving itself to disk while the parent
   * was only paging through attachments.
   *
   * Returning `null` for that commit routes it into the loading branch below
   * (`blob && !objectUrl`), so the viewer shows the spinner it would have
   * shown anyway, one frame longer.
   */
  const [urlEntry, setUrlEntry] = useState<{ blob: Blob; url: string } | null>(null);

  useEffect(() => {
    if (!blob) {
      setUrlEntry(null);
      return;
    }

    const url = URL.createObjectURL(blob);
    setUrlEntry({ blob, url });

    return () => {
      URL.revokeObjectURL(url);
      setUrlEntry(null);
    };
  }, [blob]);

  // Derived during render, so it can never describe a different file than
  // `previewKind` and `blob` do in the same commit.
  const objectUrl = urlEntry && urlEntry.blob === blob ? urlEntry.url : null;

  const [text, setText] = useState<string | null>(null);
  const [isTextTruncated, setIsTextTruncated] = useState(false);

  useEffect(() => {
    if (!blob || previewKind !== 'text') {
      setText(null);
      setIsTextTruncated(false);
      return;
    }

    let cancelled = false;
    const truncated = blob.size > TEXT_PREVIEW_LIMIT_BYTES;
    const slice = truncated ? blob.slice(0, TEXT_PREVIEW_LIMIT_BYTES) : blob;

    void decodeText(slice, charsetFromContentType(contentType))
      .then((value) => {
        if (cancelled) return;
        setText(value);
        setIsTextTruncated(truncated);
      })
      .catch(() => {
        if (cancelled) return;
        setText(null);
        setIsTextTruncated(false);
      });

    return () => {
      cancelled = true;
    };
  }, [blob, previewKind, contentType]);

  return {
    blob,
    mimeType,
    previewKind,
    objectUrl,
    text,
    isTextTruncated,
    // The object URL is minted in a passive effect, so there is one commit on
    // which the bytes are here and the URL is not. Counting that as loading is
    // what stops the preview flashing its error card on every success.
    isLoading:
      (query.isPending && query.fetchStatus === 'fetching') || Boolean(blob && !objectUrl),
    isError: query.isError,
    error: query.error,
    refetch: () => void query.refetch(),
  };
}
