package org.booklore.service.file;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.nio.file.attribute.FileTime;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Instant;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

class CopyOnWriteFilesTest {
    @TempDir
    Path temporary;

    @Test
    void clonesIndependentFilesOrLeavesTheOriginalsInPlace() throws IOException {
        var supported = CopyOnWriteFiles.supported();
        assumeTrue(supported.isPresent());
        var copying = supported.orElseThrow();
        Path root = temporary.toRealPath();
        Path source = Files.writeString(root.resolve("source.epub"), "matching file contents");
        Path target = Files.writeString(root.resolve("target.epub"), "matching file contents");
        Path stage = root.resolve("staged");
        Files.setPosixFilePermissions(target, PosixFilePermissions.fromString("rw-r-----"));
        Files.setLastModifiedTime(target, FileTime.from(Instant.parse("2024-01-04T08:34:22Z")));
        var sourceKey = key(source);
        var targetKey = key(target);

        try {
            copying.cloneWithAttributes(source, target, stage);
        } catch (IOException error) {
            assertNotEquals("apfs", Files.getFileStore(root).type().toLowerCase(), error::getMessage);
            assertEquals(sourceKey, key(source));
            assertEquals(targetKey, key(target));
            assertEquals(-1, Files.mismatch(source, target));
            return;
        }

        assertEquals(-1, Files.mismatch(target, stage));
        assertEquals(Files.getPosixFilePermissions(target), Files.getPosixFilePermissions(stage));
        assertEquals(Files.getLastModifiedTime(target), Files.getLastModifiedTime(stage));
        var stagedKey = key(stage);
        assertNotEquals(sourceKey, stagedKey);
        assertNotEquals(targetKey, stagedKey);
        copying.swap(target, stage);
        assertEquals(sourceKey, key(source));
        assertEquals(stagedKey, key(target));
        assertEquals(targetKey, key(stage));
        Files.delete(stage);
        Files.writeString(target, "independent edit");
        assertEquals("matching file contents", Files.readString(source));
    }

    private static Object key(Path file) throws IOException {
        return Files.readAttributes(file, BasicFileAttributes.class).fileKey();
    }
}

