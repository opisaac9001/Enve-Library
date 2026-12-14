package org.booklore.service.file;

import java.io.IOException;
import java.lang.foreign.Arena;
import java.lang.foreign.FunctionDescriptor;
import java.lang.foreign.Linker;
import java.lang.foreign.MemorySegment;
import java.lang.invoke.MethodHandle;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributeView;
import java.nio.file.attribute.PosixFileAttributeView;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.Locale;
import java.util.Optional;

import static java.lang.foreign.ValueLayout.ADDRESS;
import static java.lang.foreign.ValueLayout.JAVA_INT;
import static java.lang.foreign.ValueLayout.JAVA_LONG;
import static java.nio.file.LinkOption.NOFOLLOW_LINKS;

final class CopyOnWriteFiles {
    private static final int MAC_CWD = -2;
    private static final int LINUX_CWD = -100;
    private static final int EXCHANGE = 2;
    private static final int MAC_CLONE_NO_SYMLINKS = 0x0008;
    private static final int MAC_COPY_METADATA = 7;
    private static final int MAC_COPY_CHECK = 1 << 16;
    private static final int MAC_COPY_EXTENDED = (1 << 0) | (1 << 2);
    private static final int MAC_COPY_NOFOLLOW = (1 << 18) | (1 << 19);
    private static final int LINUX_NOFOLLOW = 0x20000;
    private static final long FICLONE = 0x40049409L;

    private final boolean mac;
    private final MethodHandle clone;
    private final MethodHandle exchange;
    private final MethodHandle copyMetadata;
    private final MethodHandle open;
    private final MethodHandle close;
    private final MethodHandle listAttributes;

    private CopyOnWriteFiles(Linker linker, boolean mac) {
        this.mac = mac;
        exchange = bind(linker, mac ? "renameatx_np" : "renameat2",
                FunctionDescriptor.of(JAVA_INT, JAVA_INT, ADDRESS, JAVA_INT, ADDRESS, JAVA_INT));
        if (mac) {
            clone = bind(linker, "clonefile", FunctionDescriptor.of(JAVA_INT, ADDRESS, ADDRESS, JAVA_INT));
            copyMetadata = bind(linker, "copyfile", FunctionDescriptor.of(JAVA_INT, ADDRESS, ADDRESS, ADDRESS, JAVA_INT));
            open = close = listAttributes = null;
        } else {
            clone = bind(linker, "ioctl", FunctionDescriptor.of(JAVA_INT, JAVA_INT, JAVA_LONG, JAVA_INT),
                    Linker.Option.firstVariadicArg(2));
            open = bind(linker, "open", FunctionDescriptor.of(JAVA_INT, ADDRESS, JAVA_INT));
            close = bind(linker, "close", FunctionDescriptor.of(JAVA_INT, JAVA_INT));
            listAttributes = bind(linker, "llistxattr", FunctionDescriptor.of(JAVA_LONG, ADDRESS, ADDRESS, JAVA_LONG));
            copyMetadata = null;
        }
    }

    static Optional<CopyOnWriteFiles> supported() {
        String os = System.getProperty("os.name", "").toLowerCase(Locale.ROOT);
        String arch = System.getProperty("os.arch", "");
        if (!os.contains("mac") && !(os.equals("linux") && (arch.equals("aarch64") || arch.equals("amd64"))))
            return Optional.empty();
        try {
            return Optional.of(new CopyOnWriteFiles(Linker.nativeLinker(), os.contains("mac")));
        } catch (RuntimeException | LinkageError error) {
            return Optional.empty();
        }
    }

    private static MethodHandle bind(Linker linker, String name, FunctionDescriptor signature, Linker.Option... options) {
        return linker.downcallHandle(linker.defaultLookup().find(name).orElseThrow(), signature, options);
    }

    void cloneWithAttributes(Path content, Path attributes, Path stage) throws IOException {
        try (Arena arena = Arena.ofConfined()) {
            var from = arena.allocateFrom(content.toString());
            var old = arena.allocateFrom(attributes.toString());
            var staged = arena.allocateFrom(stage.toString());
            if (mac) {
                int check = MAC_COPY_CHECK | MAC_COPY_EXTENDED | MAC_COPY_NOFOLLOW;
                if ((int) copyMetadata.invokeExact(from, MemorySegment.NULL, MemorySegment.NULL, check) != 0 ||
                        (int) copyMetadata.invokeExact(old, MemorySegment.NULL, MemorySegment.NULL, check) != 0)
                    throw new IOException("The files have extended attributes this clone cannot preserve.");
                if ((int) clone.invokeExact(from, staged, MAC_CLONE_NO_SYMLINKS) != 0)
                    throw new IOException("The filesystem declined the clone.");
                if ((int) copyMetadata.invokeExact(old, staged, MemorySegment.NULL, MAC_COPY_METADATA | MAC_COPY_NOFOLLOW) != 0)
                    throw new IOException("The original file attributes could not be preserved.");
                return;
            }

            if ((long) listAttributes.invokeExact(old, MemorySegment.NULL, 0L) != 0)
                throw new IOException("The original has extended attributes this clone cannot preserve.");
            var sourceView = Files.getFileAttributeView(attributes, PosixFileAttributeView.class, NOFOLLOW_LINKS);
            var source = sourceView.readAttributes();
            int mode = (int) Files.getAttribute(attributes, "unix:mode", NOFOLLOW_LINKS);
            if ((mode & 07000) != 0) throw new IOException("The original has special file permissions.");
            Files.createFile(stage, PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------")));
            if ((long) listAttributes.invokeExact(staged, MemorySegment.NULL, 0L) != 0)
                throw new IOException("The destination has extended attributes this clone cannot preserve.");
            int in = (int) open.invokeExact(from, LINUX_NOFOLLOW);
            if (in < 0) throw new IOException("The original file could not be opened.");
            try {
                int out = (int) open.invokeExact(staged, LINUX_NOFOLLOW | 1);
                if (out < 0) throw new IOException("The staging file could not be opened.");
                try {
                    if ((int) clone.invokeExact(out, FICLONE, in) != 0)
                        throw new IOException("The filesystem declined the clone.");
                } finally {
                    int ignored = (int) close.invokeExact(out);
                }
            } finally {
                int ignored = (int) close.invokeExact(in);
            }
            var target = Files.getFileAttributeView(stage, PosixFileAttributeView.class, NOFOLLOW_LINKS);
            var current = target.readAttributes();
            if (!current.owner().equals(source.owner())) target.setOwner(source.owner());
            if (!current.group().equals(source.group())) target.setGroup(source.group());
            target.setPermissions(source.permissions());
            Files.getFileAttributeView(stage, BasicFileAttributeView.class, NOFOLLOW_LINKS)
                    .setTimes(source.lastModifiedTime(), source.lastAccessTime(), source.creationTime());
        } catch (IOException error) {
            throw error;
        } catch (Throwable error) {
            if (error instanceof Error failure) throw failure;
            throw new IOException("Native file cloning could not be completed.", error);
        }
    }

    void swap(Path one, Path two) throws IOException {
        try (Arena arena = Arena.ofConfined()) {
            int cwd = mac ? MAC_CWD : LINUX_CWD;
            if ((int) exchange.invokeExact(cwd, arena.allocateFrom(one.toString()), cwd,
                    arena.allocateFrom(two.toString()), EXCHANGE) != 0)
                throw new IOException("The filesystem declined the atomic swap.");
        } catch (IOException error) {
            throw error;
        } catch (Throwable error) {
            if (error instanceof Error failure) throw failure;
            throw new IOException("Native file exchange could not be completed.", error);
        }
    }
}

