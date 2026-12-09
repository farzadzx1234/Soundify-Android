package com.soundify.app.media;

import android.net.Uri;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.annotation.OptIn;
import androidx.media3.common.C;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DataSource;
import androidx.media3.datasource.DataSpec;
import androidx.media3.datasource.TransferListener;

import java.io.IOException;
import java.util.Map;

/**
 * Bounded HTTP Range DataSource for progressive media streams.
 *
 * Google CDN throttles continuous single-GET reads on progressive googlevideo.com URLs down to ~15 KB/s.
 * Splitting progressive reads into sequential 2 MB HTTP Range slices unlocks full line bandwidth (~5+ MB/s)
 * while remaining completely transparent to ExoPlayer and local/Soundify URLs.
 */
@OptIn(markerClass = UnstableApi.class)
public class ChunkedDataSource implements DataSource {

    public static final class Factory implements DataSource.Factory {
        private final DataSource.Factory upstreamFactory;
        private final long chunkBytes;

        public Factory(@NonNull DataSource.Factory upstreamFactory, long chunkBytes) {
            this.upstreamFactory = upstreamFactory;
            this.chunkBytes = Math.max(256L * 1024L, chunkBytes);
        }

        @NonNull
        @Override
        public DataSource createDataSource() {
            return new ChunkedDataSource(upstreamFactory.createDataSource(), chunkBytes);
        }
    }

    // Stream enough initial audio (2 MB ≈ 60–120s including M4A moov / ID3 art) on the first HTTP socket
    // so ExoPlayer never stalls or breaks on a chunk boundary 3–7 seconds into playback.
    private static final long INITIAL_SLICE_BYTES = 2048L * 1024L;

    private final DataSource upstream;
    private final long chunkBytes;

    @Nullable
    private DataSpec baseSpec;
    private long position = 0L;
    private long bytesRemaining = 0L;
    private long chunkRemaining = 0L;
    private boolean chunkOpen = false;
    private boolean passthrough = false;

    public ChunkedDataSource(@NonNull DataSource upstream, long chunkBytes) {
        this.upstream = upstream;
        this.chunkBytes = Math.max(256L * 1024L, chunkBytes);
    }

    @Override
    public void addTransferListener(@NonNull TransferListener transferListener) {
        upstream.addTransferListener(transferListener);
    }

    @Override
    public long open(@NonNull DataSpec dataSpec) throws IOException {
        baseSpec = dataSpec;
        position = dataSpec.position;
        chunkOpen = false;
        chunkRemaining = 0L;

        Uri uri = dataSpec.uri;
        String host = uri.getHost();
        String clenParam = uri.getQueryParameter("clen");
        long total = -1L;
        if (clenParam != null && !clenParam.isEmpty()) {
            try {
                total = Long.parseLong(clenParam.trim());
            } catch (NumberFormatException ignored) {
                total = -1L;
            }
        }

        boolean isGoogleVideo = host != null && host.contains("googlevideo.com");
        if (!isGoogleVideo || total <= 0L || position >= total) {
            passthrough = true;
            chunkOpen = true;
            try {
                return upstream.open(dataSpec);
            } catch (Throwable err) {
                chunkOpen = false;
                try {
                    upstream.close();
                } catch (Throwable ignored) {}
                throw err;
            }
        }

        passthrough = false;
        long availableFromPos = total - position;
        bytesRemaining = dataSpec.length != C.LENGTH_UNSET
            ? Math.min(dataSpec.length, availableFromPos)
            : availableFromPos;

        if (bytesRemaining <= 0L) {
            return 0L;
        }

        try {
            openNextChunk();
        } catch (IOException firstErr) {
            close();
            baseSpec = dataSpec;
            position = dataSpec.position;
            passthrough = true;
            chunkOpen = true;
            try {
                return upstream.open(dataSpec);
            } catch (Throwable fallbackErr) {
                chunkOpen = false;
                try {
                    upstream.close();
                } catch (Throwable ignored) {}
                throw fallbackErr;
            }
        }
        return bytesRemaining;
    }

    private void openNextChunk() throws IOException {
        if (chunkOpen) {
            try {
                upstream.close();
            } finally {
                chunkOpen = false;
            }
        }
        if (baseSpec == null || bytesRemaining <= 0L) {
            chunkRemaining = 0L;
            return;
        }
        boolean isBoundedSingleChunk = (baseSpec.length != C.LENGTH_UNSET && baseSpec.length <= chunkBytes);
        long targetChunk = (position == 0L && !isBoundedSingleChunk)
            ? Math.min(INITIAL_SLICE_BYTES, chunkBytes)
            : chunkBytes;
        long reqLen = Math.min(targetChunk, bytesRemaining);
        DataSpec chunkSpec = baseSpec.buildUpon()
            .setPosition(position)
            .setLength(reqLen)
            .build();
        chunkOpen = true;
        long opened;
        try {
            opened = upstream.open(chunkSpec);
        } catch (Throwable err) {
            chunkOpen = false;
            try {
                upstream.close();
            } catch (Throwable ignored) {}
            throw err;
        }
        chunkRemaining = opened != C.LENGTH_UNSET ? Math.min(opened, reqLen) : reqLen;
    }

    @Override
    public int read(@NonNull byte[] buffer, int offset, int length) throws IOException {
        if (length == 0) {
            return 0;
        }
        if (passthrough) {
            return upstream.read(buffer, offset, length);
        }
        if (bytesRemaining == 0L) {
            return C.RESULT_END_OF_INPUT;
        }

        while (true) {
            if (!chunkOpen || chunkRemaining == 0L) {
                if (bytesRemaining <= 0L) {
                    return C.RESULT_END_OF_INPUT;
                }
                IOException lastErr = null;
                boolean openedOk = false;
                for (int retry = 0; retry < 5; retry++) {
                    try {
                        openNextChunk();
                        openedOk = true;
                        break;
                    } catch (IOException chunkErr) {
                        lastErr = chunkErr;
                        chunkOpen = false;
                        try {
                            upstream.close();
                        } catch (Throwable ignored) {}
                        try {
                            Thread.sleep(200L * (retry + 1));
                        } catch (InterruptedException ie) {
                            Thread.currentThread().interrupt();
                            throw chunkErr;
                        }
                    }
                }
                if (!openedOk) {
                    if (baseSpec != null && bytesRemaining > 0L) {
                        try {
                            DataSpec fallbackSpec = baseSpec.buildUpon()
                                .setPosition(position)
                                .setLength(bytesRemaining)
                                .build();
                            passthrough = true;
                            chunkOpen = true;
                            try {
                                upstream.open(fallbackSpec);
                            } catch (Throwable openErr) {
                                chunkOpen = false;
                                try {
                                    upstream.close();
                                } catch (Throwable ignored) {}
                                if (openErr instanceof IOException) {
                                    throw (IOException) openErr;
                                }
                                throw new IOException(openErr);
                            }
                            return upstream.read(buffer, offset, length);
                        } catch (IOException fallbackErr) {
                            throw lastErr != null ? lastErr : fallbackErr;
                        }
                    }
                    throw lastErr != null ? lastErr : new IOException("Chunked open failed");
                }
            }
            int toRead = (int) Math.min(length, Math.min(bytesRemaining, chunkRemaining));
            if (toRead <= 0) {
                return C.RESULT_END_OF_INPUT;
            }
            int read;
            try {
                read = upstream.read(buffer, offset, toRead);
            } catch (IOException readErr) {
                chunkOpen = false;
                chunkRemaining = 0L;
                try {
                    upstream.close();
                } catch (Throwable ignored) {}
                continue;
            }
            if (read == C.RESULT_END_OF_INPUT) {
                if (bytesRemaining > chunkRemaining) {
                    chunkRemaining = 0L;
                    continue;
                }
                return C.RESULT_END_OF_INPUT;
            }
            if (read > 0) {
                position += read;
                bytesRemaining -= read;
                chunkRemaining -= read;
            }
            return read;
        }
    }

    @Nullable
    @Override
    public Uri getUri() {
        Uri upstreamUri = upstream.getUri();
        if (upstreamUri != null) {
            return upstreamUri;
        }
        return baseSpec != null ? baseSpec.uri : null;
    }

    @NonNull
    @Override
    public Map<String, java.util.List<String>> getResponseHeaders() {
        return upstream.getResponseHeaders();
    }

    @Override
    public void close() throws IOException {
        baseSpec = null;
        passthrough = false;
        bytesRemaining = 0L;
        chunkRemaining = 0L;
        try {
            upstream.close();
        } finally {
            chunkOpen = false;
        }
    }
}
