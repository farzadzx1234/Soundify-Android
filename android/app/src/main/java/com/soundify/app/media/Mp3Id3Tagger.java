package com.soundify.app.media;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/**
 * Streaming ID3v2.3 tagger for MP3 files exported or cached by Soundify.
 * Embeds UTF-16LE Unicode metadata (TIT2, TPE1, TALB), unsynchronized lyrics (USLT),
 * and cover artwork (APIC) so third-party music players and car headunits display
 * full track info, lyrics, and album art offline.
 */
public final class Mp3Id3Tagger {

    private Mp3Id3Tagger() {}

    /**
     * Checks whether raw file starts with an MP3 ID3 tag, MPEG frame sync (0xFF 0xE0..FF),
     * or avoids corrupting non-MP3 containers (M4A 'ftyp', FLAC 'fLaC', OGG 'OggS', RIFF WAV).
     */
    public static boolean isLikelyMp3OrTaggable(File file) {
        if (file == null || !file.exists() || file.length() < 16L) return false;
        byte[] head = new byte[12];
        try (FileInputStream fis = new FileInputStream(file)) {
            int n = fis.read(head);
            if (n < 4) return false;
        } catch (IOException e) {
            return false;
        }
        // MP4/M4A container
        if (head[4] == 'f' && head[5] == 't' && head[6] == 'y' && head[7] == 'p') return false;
        // OGG / OPUS
        if (head[0] == 'O' && head[1] == 'g' && head[2] == 'g' && head[3] == 'S') return false;
        // FLAC
        if (head[0] == 'f' && head[1] == 'L' && head[2] == 'a' && head[3] == 'C') return false;
        // WAV / RIFF
        if (head[0] == 'R' && head[1] == 'I' && head[2] == 'F' && head[3] == 'F') return false;
        return true;
    }

    /**
     * Strips any existing ID3v2 header offset and writes a clean ID3v2.3 header
     * followed by the streamed MPEG audio payload from inputFile to outputFile.
     */
    public static boolean writeId3v23ToFile(
        File inputFile,
        File outputFile,
        String title,
        String artist,
        String album,
        byte[] coverBytes,
        String lyricsText
    ) {
        if (inputFile == null || outputFile == null || !inputFile.exists()) return false;
        if (!isLikelyMp3OrTaggable(inputFile)) {
            return copyFileStreaming(inputFile, outputFile);
        }

        byte[] id3Header = buildId3v23Header(title, artist, album, coverBytes, lyricsText);
        if (id3Header == null || id3Header.length <= 10) {
            return copyFileStreaming(inputFile, outputFile);
        }

        try (BufferedInputStream bis = new BufferedInputStream(new FileInputStream(inputFile), 32 * 1024);
             BufferedOutputStream bos = new BufferedOutputStream(new FileOutputStream(outputFile), 32 * 1024)) {
            bis.mark(16);
            byte[] peek = new byte[10];
            int read = bis.read(peek);
            long skipRemaining = 0L;
            if (read == 10 && peek[0] == 'I' && peek[1] == 'D' && peek[2] == '3') {
                int synchSize =
                    ((peek[6] & 0x7F) << 21) |
                    ((peek[7] & 0x7F) << 14) |
                    ((peek[8] & 0x7F) << 7) |
                    (peek[9] & 0x7F);
                if (synchSize > 0 && synchSize < inputFile.length()) {
                    skipRemaining = synchSize;
                } else {
                    bis.reset();
                }
            } else {
                bis.reset();
            }

            while (skipRemaining > 0L) {
                long skipped = bis.skip(skipRemaining);
                if (skipped <= 0L) {
                    if (bis.read() < 0) break;
                    skipRemaining--;
                } else {
                    skipRemaining -= skipped;
                }
            }

            bos.write(id3Header);
            byte[] buf = new byte[32 * 1024];
            int len;
            while ((len = bis.read(buf)) > 0) {
                bos.write(buf, 0, len);
            }
            bos.flush();
            return true;
        } catch (IOException e) {
            return false;
        }
    }

    public static byte[] buildId3v23Header(
        String title,
        String artist,
        String album,
        byte[] coverBytes,
        String lyricsText
    ) {
        try {
            ByteArrayOutputStream frames = new ByteArrayOutputStream();
            if (title != null && !title.trim().isEmpty()) {
                writeUtf16Frame(frames, "TIT2", title.trim());
            }
            if (artist != null && !artist.trim().isEmpty()) {
                writeUtf16Frame(frames, "TPE1", artist.trim());
            }
            if (album != null && !album.trim().isEmpty()) {
                writeUtf16Frame(frames, "TALB", album.trim());
            }
            if (lyricsText != null && !lyricsText.trim().isEmpty()) {
                writeUsltFrame(frames, lyricsText.trim());
            }
            if (coverBytes != null && coverBytes.length > 16) {
                writeApicFrame(frames, coverBytes);
            }

            byte[] frameBytes = frames.toByteArray();
            if (frameBytes.length == 0) return null;

            ByteArrayOutputStream tag = new ByteArrayOutputStream(10 + frameBytes.length);
            // "ID3" + version 2.3.0 + flags(0)
            tag.write('I');
            tag.write('D');
            tag.write('3');
            tag.write(0x03);
            tag.write(0x00);
            tag.write(0x00);
            writeSynchsafeInt(tag, frameBytes.length);
            tag.write(frameBytes);
            return tag.toByteArray();
        } catch (IOException e) {
            return null;
        }
    }

    private static void writeUtf16Frame(ByteArrayOutputStream out, String frameId, String text) throws IOException {
        byte[] textUtf16 = text.getBytes(StandardCharsets.UTF_16LE);
        // 1 byte encoding (0x01 = UTF-16 with BOM) + 2 byte LE BOM (0xFF 0xFE) + payload
        int payloadLen = 3 + textUtf16.length;
        out.write(frameId.getBytes(StandardCharsets.US_ASCII));
        writeBigEndianInt(out, payloadLen);
        out.write(0x00);
        out.write(0x00);
        out.write(0x01);
        out.write(0xFF);
        out.write(0xFE);
        out.write(textUtf16);
    }

    private static void writeUsltFrame(ByteArrayOutputStream out, String lyricsText) throws IOException {
        byte[] textUtf16 = lyricsText.getBytes(StandardCharsets.UTF_16LE);
        // 1 byte encoding (0x01) + 3 bytes lang ("eng") + 4 bytes empty UTF-16LE descriptor (FF FE 00 00) + 2 bytes LE BOM + lyrics bytes
        int payloadLen = 1 + 3 + 4 + 2 + textUtf16.length;
        out.write("USLT".getBytes(StandardCharsets.US_ASCII));
        writeBigEndianInt(out, payloadLen);
        out.write(0x00);
        out.write(0x00);
        out.write(0x01);
        out.write('e');
        out.write('n');
        out.write('g');
        out.write(0xFF);
        out.write(0xFE);
        out.write(0x00);
        out.write(0x00);
        out.write(0xFF);
        out.write(0xFE);
        out.write(textUtf16);
    }

    private static void writeApicFrame(ByteArrayOutputStream out, byte[] imageBytes) throws IOException {
        boolean isPng = imageBytes.length >= 4
            && (imageBytes[0] & 0xFF) == 0x89
            && imageBytes[1] == 0x50
            && imageBytes[2] == 0x4E
            && imageBytes[3] == 0x47;
        String mime = isPng ? "image/png" : "image/jpeg";
        byte[] mimeBytes = mime.getBytes(StandardCharsets.US_ASCII);
        // encoding(0x00) + mime + 0x00 + pictureType(0x03 Front Cover) + emptyDesc(0x00) + imageBytes
        int payloadLen = 1 + mimeBytes.length + 1 + 1 + 1 + imageBytes.length;
        out.write("APIC".getBytes(StandardCharsets.US_ASCII));
        writeBigEndianInt(out, payloadLen);
        out.write(0x00);
        out.write(0x00);
        out.write(0x00);
        out.write(mimeBytes);
        out.write(0x00);
        out.write(0x03);
        out.write(0x00);
        out.write(imageBytes);
    }

    private static void writeBigEndianInt(OutputStream out, int value) throws IOException {
        out.write((value >>> 24) & 0xFF);
        out.write((value >>> 16) & 0xFF);
        out.write((value >>> 8) & 0xFF);
        out.write(value & 0xFF);
    }

    private static void writeSynchsafeInt(OutputStream out, int value) throws IOException {
        out.write((value >>> 21) & 0x7F);
        out.write((value >>> 14) & 0x7F);
        out.write((value >>> 7) & 0x7F);
        out.write(value & 0x7F);
    }

    public static boolean copyFileStreaming(File src, File dst) {
        try (InputStream is = new BufferedInputStream(new FileInputStream(src), 32 * 1024);
             OutputStream os = new BufferedOutputStream(new FileOutputStream(dst), 32 * 1024)) {
            byte[] buf = new byte[32 * 1024];
            int n;
            while ((n = is.read(buf)) > 0) {
                os.write(buf, 0, n);
            }
            os.flush();
            return true;
        } catch (IOException e) {
            return false;
        }
    }
}
