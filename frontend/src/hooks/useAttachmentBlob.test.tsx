import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAttachmentBlob } from './useAttachmentBlob';

const DOCX_MIME =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const DOCX = { href: '/api/v1/files/doc', fileName: 'exam.docx', mime: DOCX_MIME };
const PDF = { href: '/api/v1/files/sheet', fileName: 'worksheet.pdf', mime: 'application/pdf' };

/**
 * Object URLs are opaque strings, so the test keeps its own url -> blob-type
 * map. That is what lets an assertion say "this url is the DOCX's", which is
 * the whole point: the bug is not a wrong `previewKind` or a wrong url, it is
 * the two belonging to DIFFERENT files in the same committed render.
 */
const urlTypes = new Map<string, string>();
let urlCounter = 0;

/** Every (previewKind, objectUrl) pair this hook has reported, in order. */
let renders: Array<{ kind: string; url: string | null }> = [];

function Probe({ href, fileName }: { href: string; fileName: string }) {
  const { previewKind, objectUrl } = useAttachmentBlob(href, fileName);
  renders.push({ kind: previewKind, url: objectUrl });
  return null;
}

beforeEach(() => {
  urlTypes.clear();
  urlCounter = 0;
  renders = [];

  URL.createObjectURL = vi.fn((blob: Blob) => {
    const url = `blob:test/${++urlCounter}`;
    urlTypes.set(url, blob.type);
    return url;
  }) as unknown as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn();

  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const href = String(input);
    const file = href.includes('doc') ? DOCX : PDF;
    return new Response(new Blob([new Uint8Array([1, 2, 3])], { type: file.mime }), {
      headers: { 'content-type': file.mime },
    });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useAttachmentBlob — the url and the kind must describe the same file', () => {
  it('never pairs a new file\'s previewKind with the previous file\'s objectUrl', async () => {
    // Reported from production: arrowing between attachments downloads the
    // .docx. `AttachmentPreview` renders `<iframe src={objectUrl}>` for
    // `previewKind === 'pdf'`, and an iframe pointed at docx bytes is a
    // download in Chrome -- so a single committed render carrying the new
    // file's KIND and the old file's URL is enough to save a file to disk.
    //
    // The PDF is viewed first so the second visit is served from the query
    // cache synchronously, which is what removes the loading render that would
    // otherwise hide the mismatch.
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: Infinity } },
    });

    const view = render(
      <QueryClientProvider client={client}>
        <Probe href={PDF.href} fileName={PDF.fileName} />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(renders.at(-1)?.url).toBeTruthy());

    view.rerender(
      <QueryClientProvider client={client}>
        <Probe href={DOCX.href} fileName={DOCX.fileName} />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      const last = renders.at(-1);
      expect(last?.kind).toBe('docx');
      expect(last?.url && urlTypes.get(last.url)).toBe(DOCX_MIME);
    });

    // Back to the PDF, now cached: this is the transition that downloads.
    view.rerender(
      <QueryClientProvider client={client}>
        <Probe href={PDF.href} fileName={PDF.fileName} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(renders.at(-1)?.kind).toBe('pdf'));

    const mismatched = renders.filter(
      (entry) => entry.url !== null && urlTypes.get(entry.url) !== undefined &&
        ((entry.kind === 'pdf' && urlTypes.get(entry.url) === DOCX_MIME) ||
         (entry.kind === 'docx' && urlTypes.get(entry.url) === 'application/pdf')),
    );

    expect(
      mismatched,
      `a committed render paired the wrong file's bytes with the preview kind: ${JSON.stringify(mismatched)}`,
    ).toEqual([]);
  });
});
